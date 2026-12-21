import {randomUUID,createHash} from 'node:crypto';
import Database from '../../../database/database-manager.js';
import Posts from '../../posts/repositories/posts.repository.js';
import {fail} from './auth.js';
const permissions={POST:'moderation:posts:remove',COMMENT:'moderation:comments:remove',MESSAGE:'moderation:messages:remove',SUSPEND:'moderation:users:suspend',FREEZE:'moderation:users:freeze'};
export function createModerationRepository(database=Database){return {async execute(identity,type,id,input){
  const hash=createHash('sha256').update(JSON.stringify([type,id,input.action,input.reason,input.expiresAt??null])).digest('hex');
  const value=await database.transaction(async client=>{
    await client.query("SET LOCAL lock_timeout='5s'");await client.query("SET LOCAL statement_timeout='15s'");
    const {rows:[reviewer]}=await client.query(`SELECT r.backend_user_id,r.permissions FROM users.dashboard_moderation_reviewers r
      JOIN auth.users u ON u.id=r.backend_user_id AND u.status='ACTIVE'
      WHERE r.issuer=$1 AND r.dashboard_user_id=$2 AND r.is_active
      AND NOT EXISTS(SELECT 1 FROM users.account_moderation_restrictions x WHERE x.user_id=u.id AND (x.expires_at IS NULL OR x.expires_at>clock_timestamp()))
      FOR SHARE OF r,u`,[identity.issuer,identity.dashboardUserId]);
    const audit=async(outcome,actionId=null)=>client.query(`INSERT INTO users.dashboard_moderation_access_audit
      (issuer,dashboard_user_id,backend_user_id,action_id,target_type,target_id,action,outcome) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
      [identity.issuer,identity.dashboardUserId,reviewer?.backend_user_id??null,actionId,type,id,input.action,outcome]);
    const reject=async(status,code,message,outcome)=>{await audit(outcome);return {error:fail(status,code,message)};};
    if(!reviewer?.permissions.includes(permissions[type==='USER'?input.action:type]))return reject(403,'FORBIDDEN','Explicit moderation permission required.','DENIED');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[JSON.stringify([identity.issuer,identity.dashboardUserId,input.idempotencyKey])]);
    const {rows:[previous]}=await client.query(`SELECT id,request_hash,result FROM users.dashboard_moderation_actions
      WHERE issuer=$1 AND dashboard_user_id=$2 AND idempotency_key=$3`,[identity.issuer,identity.dashboardUserId,input.idempotencyKey]);
    if(previous){
      if(previous.request_hash!==hash)return reject(409,'IDEMPOTENCY_CONFLICT','Idempotency key was used for a different action.','CONFLICT');
      await audit('RETRY',previous.id);return {data:{...previous.result,replayed:true}};
    }
    if(input.action==='FREEZE'){
      const delta=Date.parse(input.expiresAt)-Date.now();
      if(delta<=0||delta>30*86400000)return reject(400,'INVALID_EXPIRY','Freeze expiry must be in the future, within 30 days.','CONFLICT');
    }
    const actionId=randomUUID(),effects=[];let changed=true,revokedSessions=0;
    if(type==='USER'){
      // Active moderation staff cannot be disabled through this endpoint.
      if(id===reviewer.backend_user_id||(await client.query(`SELECT 1 FROM users.dashboard_moderation_reviewers WHERE backend_user_id=$1 AND is_active LIMIT 1`,[id])).rows.length)
        return reject(403,'PROTECTED_TARGET','Self and active moderation reviewer accounts are protected.','DENIED');
      const {rows:[user]}=await client.query('SELECT id,status FROM auth.users WHERE id=$1 FOR UPDATE',[id]);
      if(!user)return reject(404,'NOT_FOUND','Account not found.','NOT_FOUND');
      if(user.status!=='ACTIVE')return reject(409,'TARGET_STATE','Only existing active accounts can be restricted.','CONFLICT');
      const {rows:[restriction]}=await client.query(`SELECT * FROM users.account_moderation_restrictions WHERE user_id=$1 AND (expires_at IS NULL OR expires_at>clock_timestamp())`,[id]);
      if(restriction&&!(restriction.kind==='FROZEN'&&input.action==='SUSPEND'))return reject(409,'ALREADY_RESTRICTED','Account already has an active restriction.','CONFLICT');
      await client.query(`INSERT INTO users.account_moderation_restrictions(user_id,kind,expires_at,action_id)
        VALUES($1,$2,$3,$4) ON CONFLICT(user_id) DO UPDATE SET kind=EXCLUDED.kind,expires_at=EXCLUDED.expires_at,action_id=EXCLUDED.action_id,created_at=clock_timestamp()`,
        [id,input.action==='FREEZE'?'FROZEN':'SUSPENDED',input.expiresAt??null,actionId]);
      const removed=await client.query('DELETE FROM auth.sessions WHERE user_id=$1',[id]);revokedSessions=removed.rowCount;
      effects.push(['DISCONNECT_USER',{userId:id}]);
    }else{
      const table=type==='POST'?'explore.posts':type==='COMMENT'?'explore.comments':'chat.chat_messages';
      // Posts acquire their existing repost advisory lock before their row lock.
      if(type==='MESSAGE'){
        const {rows:[source]}=await client.query('SELECT conversation_id FROM chat.chat_messages WHERE id=$1',[id]);
        if(source)await client.query('SELECT id FROM chat.conversations WHERE id=$1 FOR UPDATE',[source.conversation_id]);
      }
      const {rows:[target]}=await client.query(`SELECT * FROM ${table} WHERE id=$1${type==='POST'?'':' FOR UPDATE'}`,[id]);
      if(!target)return reject(404,'NOT_FOUND','Content not found.','NOT_FOUND');
      if((type==='MESSAGE'?target.sent_by:target.user_id)===reviewer.backend_user_id)return reject(403,'SELF_MODERATION','Self moderation is forbidden.','DENIED');
      if(type==='POST'){
        if(target.deleted_at)changed=false;
        else{
          const deleted=await Posts.softDeleteOwned({postId:id,userId:target.user_id,client});
          if(!deleted)return reject(409,'TARGET_CHANGED','Content changed; refresh before retrying.','CONFLICT');
          const assetIds=deleted.storage_sync_assets.map(a=>a.id);if(assetIds.length)effects.push(['STORAGE_SYNC',{assetIds}]);
        }
      }else if(type==='COMMENT'){
        await client.query('DELETE FROM explore.comments WHERE id=$1',[id]);
      }else{
        if(target.change_request_id||target.group_event)return reject(403,'SYSTEM_MESSAGE','System notices cannot be removed.','DENIED');
        if(target.deleted_at)changed=false;
        else{
          await client.query('UPDATE chat.chat_messages SET deleted_at=CURRENT_TIMESTAMP WHERE id=$1',[id]);
          await client.query("INSERT INTO chat.event_outbox(conversation_id,message_id,event_type) VALUES($1,$2,'message.deleted')",[target.conversation_id,id]);
        }
      }
    }
    const result={actionId,target:{type,id},action:input.action,changed,expiresAt:input.expiresAt??null,revokedSessions,replayed:false};
    await client.query(`INSERT INTO users.dashboard_moderation_actions(id,issuer,dashboard_user_id,backend_user_id,idempotency_key,request_hash,target_type,target_id,action,reason,result)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,[actionId,identity.issuer,identity.dashboardUserId,reviewer.backend_user_id,input.idempotencyKey,hash,type,id,input.action,input.reason,result]);
    for(const [kind,payload]of effects)await client.query('INSERT INTO users.dashboard_moderation_effects(action_id,kind,payload) VALUES($1,$2,$3)',[actionId,kind,payload]);
    await audit('SUCCESS',actionId);return {data:result};
  });
  if(value.error)throw value.error;return value.data;
}};}
export default createModerationRepository();
