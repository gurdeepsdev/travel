import {createHash} from 'node:crypto';
import {z} from 'zod';
import Database from '../../../database/database-manager.js';
import {fail} from './auth.js';
const sources={USER:{table:'users.users_reports',where:'reported_user_id IS NOT NULL'},POST:{table:'users.users_reports',where:'reported_post_id IS NOT NULL'},
  MESSAGE:{table:'chat.message_reports',where:'TRUE'},GROUP:{table:'users.entity_reports',where:"target_type='GROUP'"},COMMUNITY:{table:'users.entity_reports',where:"target_type='COMMUNITY'"}};
const base=`SELECT q.*,q.created_at::text AS cursor_time,p.username AS reporter_username,p.display_name AS reporter_name
  FROM users.dashboard_reports_queue q LEFT JOIN users.profiles p ON p.user_id=q.reporter_id AND p.deleted_at IS NULL`;
const map=r=>({id:r.id,type:r.report_type,reporter:{userId:r.reporter_id,username:r.reporter_username??null,displayName:r.reporter_name??null},
  target:{id:r.target_id,type:r.report_type},reasonCode:r.reason_code,description:r.description,status:r.status,
  createdAt:r.created_at,updatedAt:r.updated_at,review:r.reviewed_at?{reviewerId:r.reviewed_by,reviewedAt:r.reviewed_at,message:r.resolution_note}:null});
const binding=(identity,query)=>createHash('sha256').update(JSON.stringify([identity.issuer,identity.dashboardUserId,
  Object.fromEntries(Object.entries(query).filter(([k])=>k!=='cursor').sort())])).digest('hex');
function decode(value,key){if(!value)return null;try{
  const parsed=z.object({key:z.string(),createdAt:z.string().min(1),id:z.uuid(),type:z.enum(Object.keys(sources))}).strict().parse(JSON.parse(Buffer.from(value,'base64url')));
  if(parsed.key!==key||!Number.isFinite(Date.parse(parsed.createdAt)))throw Error();return parsed;
}catch{throw fail(400,'INVALID_CURSOR','Invalid or mismatched report cursor.');}}
async function targetDetail(client,row,allowMessage){
  const id=row.target_id;
  if(row.report_type==='USER')return (await client.query(`SELECT u.id,p.username,p.display_name AS "displayName",u.status,p.deleted_at AS "deletedAt"
    FROM auth.users u LEFT JOIN users.profiles p ON p.user_id=u.id WHERE u.id=$1`,[id])).rows[0]??null;
  if(row.report_type==='POST')return (await client.query(`SELECT id,user_id AS "ownerId",caption,post_type AS "postType",visibility,deleted_at AS "deletedAt"
    FROM explore.posts WHERE id=$1`,[id])).rows[0]??null;
  if(row.report_type==='MESSAGE'){
    if(!allowMessage)return {id,contentRestricted:true};
    return (await client.query(`SELECT id,sent_by AS "senderId",conversation_id AS "conversationId",message_type AS "messageType",
      CASE WHEN deleted_at IS NULL THEN message_content ELSE NULL END AS text,deleted_at AS "deletedAt" FROM chat.chat_messages WHERE id=$1`,[id])).rows[0]??null;
  }
  const table=row.report_type==='GROUP'?'groups.groups':'community.communities';
  return (await client.query(`SELECT id,name,owner_id AS "ownerId",deleted_at AS "deletedAt" FROM ${table} WHERE id=$1`,[id])).rows[0]??null;
}
async function targetOwner(client,row){
  if(row.report_type==='USER')return row.target_id;
  const [table,column]=row.report_type==='POST'?['explore.posts','user_id']:row.report_type==='MESSAGE'?['chat.chat_messages','sent_by']:
    row.report_type==='GROUP'?['groups.groups','owner_id']:['community.communities','owner_id'];
  return (await client.query(`SELECT ${column} AS owner FROM ${table} WHERE id=$1`,[row.target_id])).rows[0]?.owner;
}
export function createDashboardReportsRepository(database=Database){return {async execute(identity,action,type,id,query={},input={}){
  const key=binding(identity,action==='HISTORY'?{...query,historyUserId:id}:query),after=['LIST','HISTORY'].includes(action)?decode(query.cursor,key):null;
  const result=await database.transaction(async client=>{
    await client.query("SET LOCAL statement_timeout='10s'");await client.query("SET LOCAL TIME ZONE 'UTC'");
    const {rows:[reviewer]}=await client.query(`SELECT r.backend_user_id,r.permissions FROM users.dashboard_report_reviewers r
      JOIN auth.users u ON u.id=r.backend_user_id AND u.status='ACTIVE'
      WHERE r.issuer=$1 AND r.dashboard_user_id=$2 AND r.is_active IS TRUE FOR SHARE OF r,u`,[identity.issuer,identity.dashboardUserId]);
    const canRead=reviewer?.permissions?.includes('reports:read'),canReview=canRead&&reviewer.permissions.includes('reports:review');
    const messageAllowed=Boolean(canRead&&reviewer.permissions.includes('reports:messages:read')&&action==='DETAIL'&&type==='MESSAGE');
    let messageIncluded=false;
    const audit=async(outcome,count=0)=>client.query(`INSERT INTO users.dashboard_report_access_audit
      (issuer,dashboard_user_id,backend_user_id,action,report_type,report_id,outcome,message_content_included,result_count,target_user_id,history_scope)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,[identity.issuer,identity.dashboardUserId,reviewer?.backend_user_id??null,action,type??null,action==='HISTORY'?null:id??null,outcome,outcome==='SUCCESS'&&messageIncluded,count,
        action==='HISTORY'?id:null,action==='HISTORY'?query.scope:null]);
    const reject=async(status,code,message,outcome)=>{await audit(outcome);return {error:fail(status,code,message)};};
    if(!canRead||(action==='REVIEW'&&!canReview))return reject(403,'FORBIDDEN','Report permission is required.','DENIED');
    if(action==='HISTORY'){
      const {rows:users}=await client.query('SELECT id FROM auth.users WHERE id=$1',[id]);
      if(!users.length)return reject(404,'NOT_FOUND','App user not found.','NOT_FOUND');
      // Summary and page share one statement snapshot; cursor applies only to the page.
      const {rows:[result]}=await client.query(`WITH filtered AS MATERIALIZED (
        ${base} WHERE (
          ($1='submitted' AND q.reporter_id=$2::uuid)
          OR ($1='received' AND (
            (q.report_type='USER' AND q.target_id=$2::uuid)
            OR (q.report_type='POST' AND EXISTS(SELECT 1 FROM explore.posts p WHERE p.id=q.target_id AND p.user_id=$2::uuid))
            OR (q.report_type='MESSAGE' AND EXISTS(SELECT 1 FROM chat.chat_messages m WHERE m.id=q.target_id AND m.sent_by=$2::uuid))
          ))
          OR ($1='owned-entities' AND (
            (q.report_type='GROUP' AND EXISTS(SELECT 1 FROM groups.groups g WHERE g.id=q.target_id AND g.owner_id=$2::uuid))
            OR (q.report_type='COMMUNITY' AND EXISTS(SELECT 1 FROM community.communities c WHERE c.id=q.target_id AND c.owner_id=$2::uuid))
          ))
        ) AND ($3::text IS NULL OR q.report_type=$3) AND ($4='ALL' OR q.status=$4)
          AND ($5::timestamptz IS NULL OR q.created_at>=$5) AND ($6::timestamptz IS NULL OR q.created_at<=$6)
      ), page AS (
        SELECT * FROM filtered WHERE ($7::timestamptz IS NULL OR (created_at,id,report_type)<($7,$8::uuid,$9::text))
        ORDER BY created_at DESC,id DESC,report_type DESC LIMIT $10
      ) SELECT (SELECT count(*)::text FROM filtered) AS total,
        COALESCE((SELECT jsonb_object_agg(report_type,count) FROM (SELECT report_type,count(*) FROM filtered GROUP BY report_type) t),'{}'::jsonb) AS by_type,
        COALESCE((SELECT jsonb_object_agg(status,count) FROM (SELECT status,count(*) FROM filtered GROUP BY status) s),'{}'::jsonb) AS by_status,
        COALESCE((SELECT jsonb_agg(p ORDER BY p.created_at DESC,p.id DESC,p.report_type DESC) FROM page p),'[]'::jsonb) AS items`,
      [query.scope,id,query.type??null,query.status,query.createdFrom??null,query.createdTo??null,
        after?.createdAt??null,after?.id??null,after?.type??null,query.limit+1]);
      const page=result.items.slice(0,query.limit),last=page.at(-1),hasMore=result.items.length>query.limit;
      const byType=Object.fromEntries(Object.keys(sources).map(type=>[type,Number(result.by_type[type]??0)]));
      const byStatus=Object.fromEntries(['PENDING','UNDER_REVIEW','RESOLVED','DISMISSED'].map(status=>[status,Number(result.by_status[status]??0)]));
      await audit('SUCCESS',page.length);
      return {data:{userId:id,scope:query.scope,summary:{total:Number(result.total),byType,byStatus},reports:page.map(map),
        pagination:{hasMore,nextCursor:hasMore?Buffer.from(JSON.stringify({key,createdAt:last.cursor_time,id:last.id,type:last.report_type})).toString('base64url'):null}}};
    }
    if(action==='LIST'){
      const search=query.search?.replace(/[\\%_]/g,'\\$&');
      const {rows}=await client.query(`${base} WHERE ($1::text IS NULL OR q.report_type=$1)
        AND ($2='ALL' OR q.status=$2) AND ($3::text IS NULL OR q.reason_code ILIKE '%'||$3||'%' OR p.username ILIKE '%'||$3||'%' OR p.display_name ILIKE '%'||$3||'%' OR q.id::text=$4 OR q.target_id::text=$4)
        AND ($5::uuid IS NULL OR q.reporter_id=$5) AND ($6::uuid IS NULL OR q.target_id=$6)
        AND ($7::timestamptz IS NULL OR q.created_at>=$7) AND ($8::timestamptz IS NULL OR q.created_at<=$8)
        AND ($9::timestamptz IS NULL OR (q.created_at,q.id,q.report_type)<($9,$10::uuid,$11::text))
        ORDER BY q.created_at DESC,q.id DESC,q.report_type DESC LIMIT $12`,[query.type??null,query.status,search??null,query.search??null,
        query.reporterId??null,query.targetId??null,query.createdFrom??null,query.createdTo??null,after?.createdAt??null,after?.id??null,after?.type??null,query.limit+1]);
      const page=rows.slice(0,query.limit),last=page.at(-1),hasMore=rows.length>query.limit;
      // PostgreSQL microseconds must survive cursor encoding.
      await audit('SUCCESS',page.length);
      return {data:{reports:page.map(map),pagination:{hasMore,nextCursor:hasMore?Buffer.from(JSON.stringify({key,createdAt:last.cursor_time,id:last.id,type:last.report_type})).toString('base64url'):null}}};
    }
    if(action==='REVIEW'){
      const source=sources[type];if(!source)return reject(404,'NOT_FOUND','Report not found.','NOT_FOUND');
      // Lock the real source record so concurrent review decisions cannot race.
      const {rows}=await client.query(`SELECT id FROM ${source.table} WHERE id=$1 AND ${source.where} FOR UPDATE`,[id]);
      if(!rows.length)return reject(404,'NOT_FOUND','Report not found.','NOT_FOUND');
    }
    const {rows:[row]}=await client.query(`${base} WHERE q.report_type=$1 AND q.id=$2`,[type,id]);
    if(!row)return reject(404,'NOT_FOUND','Report not found.','NOT_FOUND');
    if(action==='DETAIL'){
      const target=await targetDetail(client,row,messageAllowed);
      messageIncluded=Boolean(messageAllowed&&target?.text!=null);
      const {rows:history}=await client.query(`SELECT id,previous_status AS "previousStatus",status,message,backend_user_id AS "reviewerId",created_at AS "createdAt"
        FROM users.dashboard_report_reviews WHERE report_type=$1 AND report_id=$2 ORDER BY created_at DESC,id DESC LIMIT 50`,[type,id]);
      await audit('SUCCESS',1);return {data:{report:map(row),target,history}};
    }
    if(row.reporter_id===reviewer.backend_user_id||(await targetOwner(client,row))===reviewer.backend_user_id)
      return reject(403,'SELF_REVIEW','You cannot review a report involving your own account or content.','DENIED');
    const {rows:[last]}=await client.query('SELECT * FROM users.dashboard_report_reviews WHERE report_type=$1 AND report_id=$2 ORDER BY created_at DESC,id DESC LIMIT 1',[type,id]);
    if(row.status===input.status&&last?.status===input.status&&last.message===input.message&&last.issuer===identity.issuer&&last.dashboard_user_id===identity.dashboardUserId){
      await audit('SUCCESS',1);return {data:{report:map(row),updated:false}};
    }
    if(row.status!==input.expectedStatus||!['PENDING','UNDER_REVIEW'].includes(row.status)||row.status===input.status)
      return reject(409,'REVIEW_CONFLICT','Report status has changed or is already final. Refresh the report.','CONFLICT');
    const source=sources[type],storedStatus=['USER','POST'].includes(type)&&input.status==='DISMISSED'?'REJECTED':input.status;
    await client.query(`UPDATE ${source.table} SET status=$2,reviewed_by=$3,reviewed_at=clock_timestamp(),resolution_note=$4,updated_at=clock_timestamp() WHERE id=$1 AND ${source.where}`,
      [id,storedStatus,reviewer.backend_user_id,input.message]);
    await client.query(`INSERT INTO users.dashboard_report_reviews(report_type,report_id,previous_status,status,message,issuer,dashboard_user_id,backend_user_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[type,id,row.status,input.status,input.message,identity.issuer,identity.dashboardUserId,reviewer.backend_user_id]);
    const {rows:[updated]}=await client.query(`${base} WHERE q.report_type=$1 AND q.id=$2`,[type,id]);
    await audit('SUCCESS',1);return {data:{report:map(updated),updated:true}};
  });
  if(result.error)throw result.error;return result.data;
}};}
export default createDashboardReportsRepository();
