import {createHash} from 'node:crypto';
import {z} from 'zod';
import Database from '../../database/database-manager.js';
import AppError from '../../core/errors/app-error.js';
const fail=(statusCode,code,message)=>new AppError({statusCode,code:`SUPPORT.${code}`,message});
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const cursorSchema=z.object({key:z.string(),createdAt:z.iso.datetime({offset:true}),id:z.uuid()}).strict();
const decode=(cursor,key)=>{if(!cursor)return null;try{
  const parsed=cursorSchema.parse(JSON.parse(Buffer.from(cursor,'base64url').toString('utf8')));if(parsed.key!==key)throw Error();return parsed;
}catch{throw fail(400,'INVALID_CURSOR','Invalid or mismatched support cursor.');}};
const timestamp=alias=>`to_char(${alias}.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time`;
const ticketFields=row=>({id:row.id,subject:row.subject,category:row.category,status:row.status,
  messageCount:Number(row.message_count),lastMessageAt:row.last_message_at,createdAt:row.created_at,updatedAt:row.updated_at});
const messageFields=row=>({id:row.id,ticketId:row.ticket_id,senderType:row.sender_type,message:row.message,createdAt:row.created_at});
const base=`SELECT t.*,(SELECT count(*) FROM support.messages m WHERE m.ticket_id=t.id AND NOT m.is_internal) AS message_count,
  (SELECT max(m.created_at) FROM support.messages m WHERE m.ticket_id=t.id AND NOT m.is_internal) AS last_message_at`;
const fetchTicket=async(client,userId,id)=>(await client.query(`${base} FROM support.tickets t WHERE t.id=$1 AND t.user_id=$2`,[id,userId])).rows[0];
function page(rows,limit,key,mapper){
  const items=rows.slice(0,limit),last=items.at(-1),hasMore=rows.length>limit;
  return {items:items.map(mapper),pagination:{hasMore,nextCursor:hasMore?Buffer.from(JSON.stringify({key,createdAt:last.cursor_time,id:last.id})).toString('base64url'):null}};
}
export function createSupportRepository(database=Database){return {async execute(userId,action,{ticketId=null,query={},input={}}={}){
  const write=action==='CREATE'||action==='REPLY';
  const key=digest([userId,action,ticketId,query.status??null,query.limit??null]);
  const after=decode(query.cursor,key);
  const result=await database.transaction(async client=>{
    await client.query("SET LOCAL lock_timeout='5s'");await client.query("SET LOCAL statement_timeout='10s'");
    const audit=(outcome,id=ticketId,count=0)=>client.query(`INSERT INTO support.access_audit(actor_user_id,ticket_id,action,outcome,result_count)
      VALUES($1,$2,$3,$4,$5)`,[userId,id,action,outcome,count]);
    const reject=async(status,code,message,outcome)=>{await audit(outcome);return {error:fail(status,code,message)};};
    // Owner lock serializes write rate limits and account restriction/session changes.
    const {rows:[user]}=await client.query(`SELECT id,status FROM auth.users WHERE id=$1 FOR ${write?'UPDATE':'SHARE'}`,[userId]);
    if(!user||user.status!=='ACTIVE')return reject(403,'ACCOUNT_UNAVAILABLE','Active account is required.','DENIED');
    const {rows:restricted}=await client.query(`SELECT 1 FROM users.account_moderation_restrictions
      WHERE user_id=$1 AND (expires_at IS NULL OR expires_at>clock_timestamp())`,[userId]);
    if(restricted.length)return reject(403,'ACCOUNT_UNAVAILABLE','Account access is restricted.','DENIED');
    if(action==='CREATE'){
      const hash=digest([input.subject,input.category,input.message]);
      const {rows:[existing]}=await client.query('SELECT id,request_hash FROM support.tickets WHERE user_id=$1 AND client_request_id=$2',[userId,input.clientRequestId]);
      if(existing){
        if(existing.request_hash!==hash)return reject(409,'IDEMPOTENCY_CONFLICT','Client request ID already used with different content.','CONFLICT');
        const {rows:[message]}=await client.query('SELECT * FROM support.messages WHERE ticket_id=$1 AND is_initial AND NOT is_internal',[existing.id]);
        if(!message)throw Error('Initial support message is unavailable.');
        await audit('RETRY',existing.id,1);return {data:{ticket:ticketFields(await fetchTicket(client,userId,existing.id)),message:messageFields(message),created:false}};
      }
      const {rows:[rate]}=await client.query("SELECT count(*)::int AS count FROM support.tickets WHERE user_id=$1 AND created_at>clock_timestamp()-interval '1 hour'",[userId]);
      if(rate.count>=5)return reject(429,'RATE_LIMITED','Support ticket limit reached. Please try later.','RATE_LIMITED');
      const {rows:[ticket]}=await client.query(`INSERT INTO support.tickets(user_id,subject,category,client_request_id,request_hash)
        VALUES($1,$2,$3,$4,$5) RETURNING id`,[userId,input.subject,input.category,input.clientRequestId,hash]);
      const {rows:[message]}=await client.query(`INSERT INTO support.messages(ticket_id,sender_user_id,message,is_initial,client_request_id,request_hash)
        VALUES($1,$2,$3,true,$4,$5) RETURNING *`,[ticket.id,userId,input.message,input.clientRequestId,digest([input.message])]);
      await audit('SUCCESS',ticket.id,1);return {data:{ticket:ticketFields(await fetchTicket(client,userId,ticket.id)),message:messageFields(message),created:true}};
    }
    if(action==='LIST'){
      const {rows}=await client.query(`${base},${timestamp('t')} FROM support.tickets t
        WHERE t.user_id=$1 AND ($2='ALL' OR t.status=$2)
        AND ($3::timestamptz IS NULL OR (t.created_at,t.id)<($3,$4::uuid))
        ORDER BY t.created_at DESC,t.id DESC LIMIT $5`,[userId,query.status,after?.createdAt??null,after?.id??null,query.limit+1]);
      const data=page(rows,query.limit,key,ticketFields);await audit('SUCCESS',null,data.items.length);
      return {data:{tickets:data.items,pagination:data.pagination}};
    }
    const {rows:[owned]}=await client.query(`SELECT id,status FROM support.tickets WHERE id=$1 AND user_id=$2 FOR ${write?'UPDATE':'SHARE'}`,[ticketId,userId]);
    if(!owned)return reject(404,'NOT_FOUND','Support ticket not found.','NOT_FOUND');
    if(action==='DETAIL'){
      const {rows}=await client.query(`SELECT m.*,${timestamp('m')} FROM support.messages m WHERE m.ticket_id=$1 AND NOT m.is_internal
        AND ($2::timestamptz IS NULL OR (m.created_at,m.id)>($2,$3::uuid)) ORDER BY m.created_at,m.id LIMIT $4`,
        [ticketId,after?.createdAt??null,after?.id??null,query.limit+1]);
      const data=page(rows,query.limit,key,messageFields);await audit('SUCCESS',ticketId,data.items.length);
      return {data:{ticket:ticketFields(await fetchTicket(client,userId,ticketId)),messages:data.items,pagination:data.pagination}};
    }
    const hash=digest([input.message]);
    const {rows:[existing]}=await client.query(`SELECT * FROM support.messages WHERE ticket_id=$1 AND sender_type='USER' AND sender_user_id=$2 AND client_request_id=$3`,[ticketId,userId,input.clientRequestId]);
    if(existing){
      if(existing.request_hash!==hash||existing.is_initial)return reject(409,'IDEMPOTENCY_CONFLICT','Client request ID already used with different content or operation.','CONFLICT');
      await audit('RETRY',ticketId,1);return {data:{ticket:ticketFields(await fetchTicket(client,userId,ticketId)),message:messageFields(existing),created:false}};
    }
    if(['RESOLVED','CLOSED'].includes(owned.status))return reject(409,'TICKET_CLOSED','Replies are not allowed on resolved or closed tickets.','CONFLICT');
    const {rows:[rate]}=await client.query(`SELECT count(*)::int AS count FROM support.messages WHERE sender_user_id=$1 AND sender_type='USER'
      AND NOT is_initial AND created_at>clock_timestamp()-interval '1 hour'`,[userId]);
    if(rate.count>=30)return reject(429,'RATE_LIMITED','Support reply limit reached. Please try later.','RATE_LIMITED');
    const {rows:[message]}=await client.query(`INSERT INTO support.messages(ticket_id,sender_user_id,message,client_request_id,request_hash)
      VALUES($1,$2,$3,$4,$5) RETURNING *`,[ticketId,userId,input.message,input.clientRequestId,hash]);
    await client.query(`UPDATE support.tickets SET status=CASE WHEN status='WAITING_FOR_USER' THEN 'OPEN' ELSE status END,
      updated_at=clock_timestamp() WHERE id=$1 AND user_id=$2`,[ticketId,userId]);
    await audit('SUCCESS',ticketId,1);return {data:{ticket:ticketFields(await fetchTicket(client,userId,ticketId)),message:messageFields(message),created:true}};
  });
  if(result.error)throw result.error;return result.data;
}};}
export default createSupportRepository();
