import Database from '../../../database/database-manager.js';
export async function processModerationEffects({database=Database,disconnect,syncStorage}){
  await database.transaction(async client=>{
    const {rows}=await client.query(`SELECT * FROM users.dashboard_moderation_effects WHERE processed_at IS NULL ORDER BY created_at,id LIMIT 20 FOR UPDATE SKIP LOCKED`);
    for(const effect of rows){
      if(effect.kind==='DISCONNECT_USER'){
        const {rows:active}=await client.query(`SELECT 1 FROM users.account_moderation_restrictions WHERE user_id=$1 AND (expires_at IS NULL OR expires_at>clock_timestamp())`,[effect.payload.userId]);
        if(active.length)await disconnect(effect.payload.userId);
      }else{
        const {rows:assets}=await client.query('SELECT id,mime_type,processing_status FROM media.assets WHERE id=ANY($1::uuid[]) AND deleted_at IS NULL',[effect.payload.assetIds]);
        await syncStorage(assets);
      }
      await client.query('UPDATE users.dashboard_moderation_effects SET processed_at=clock_timestamp() WHERE id=$1',[effect.id]);
    }
  });
}
export async function disconnectRestrictedSockets(io,database=Database){
  const sockets=[...io.of('/').sockets.values()],ids=[...new Set(sockets.map(s=>s.data.userId).filter(Boolean))];
  if(!ids.length)return;
  const {rows}=await database.query(`SELECT r.user_id,(r.expires_at IS NULL OR r.expires_at>clock_timestamp()) AS active,
    ARRAY(SELECT s.id::text FROM auth.sessions s WHERE s.user_id=r.user_id) AS session_ids
    FROM users.account_moderation_restrictions r WHERE r.user_id=ANY($1::uuid[])`,[ids]);
  const restricted=new Map(rows.map(r=>[r.user_id,r]));
  for(const socket of sockets){
    const restriction=restricted.get(socket.data.userId);
    // A short freeze expiring before the sweep must not resurrect its revoked sockets.
    if(restriction&&(restriction.active||(socket.data.sessionId&&!restriction.session_ids.includes(socket.data.sessionId))))socket.disconnect(true);
  }
}
