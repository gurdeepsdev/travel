import {createHash} from 'node:crypto';
import {z} from 'zod';
import Database from '../../../database/database-manager.js';
import {fail} from './auth.js';
const permission={LIST:'users:read',OVERVIEW:'users:read',POSTS:'users:posts:read',ITINERARIES:'users:itineraries:read'};
const fingerprint=(identity,action,target,query)=>createHash('sha256').update(JSON.stringify([identity.issuer,identity.dashboardUserId,action,target??null,
  Object.fromEntries(Object.entries(query).filter(([k])=>k!=='cursor').sort())])).digest('hex');
function position(query,key){
  if(!query.cursor)return null;
  try{
    const value=z.object({key:z.string(),createdAt:z.string().min(1),id:z.uuid(),kind:z.string().max(30)}).strict().parse(JSON.parse(Buffer.from(query.cursor,'base64url')));
    if(value.key!==key||!Number.isFinite(Date.parse(value.createdAt)))throw Error();return value;
  }catch{throw fail(400,'INVALID_CURSOR','Invalid or mismatched cursor.');}
}
function paginate(rows,limit,key){
  const page=rows.slice(0,limit),last=page.at(-1),hasMore=rows.length>limit;
  return {items:page.map(({cursor_time,kind,...row})=>({...row,...(kind==='USER'?{}:{kind})})),pagination:{hasMore,
    nextCursor:hasMore?Buffer.from(JSON.stringify({key,createdAt:last.cursor_time,id:last.id,kind:last.kind})).toString('base64url'):null}};
}
const userFields=`u.id AS "userId",p.username,p.display_name AS "displayName",u.status,u.created_at AS "createdAt",
  u.updated_at AS "updatedAt",p.deleted_at AS "profileDeletedAt",COALESCE(p.is_private,false) AS "isPrivate",
  COALESCE(p.is_verified,false) AS "isVerified",p.profile_photo_asset_id AS "profilePhotoAssetId"`;
export function createDashboardAppUsersRepository(database=Database){
  return {async read(identity,action,target,query={}){
    const key=fingerprint(identity,action,target,query),after=position(query,key);
    const result=await database.transaction(async client=>{
      await client.query("SET LOCAL statement_timeout='10s'");
      await client.query("SET LOCAL TIME ZONE 'UTC'");
      const {rows:[reviewer]}=await client.query(`SELECT r.backend_user_id,r.permissions FROM users.dashboard_app_user_reviewers r
        JOIN auth.users u ON u.id=r.backend_user_id AND u.status='ACTIVE'
        WHERE r.issuer=$1 AND r.dashboard_user_id=$2 AND r.is_active IS TRUE FOR SHARE OF r,u`,[identity.issuer,identity.dashboardUserId]);
      const allowed=reviewer?.permissions?.includes(permission[action]);
      const contacts=Boolean(allowed&&action==='OVERVIEW'&&reviewer.permissions.includes('users:contacts:read'));
      const audit=async(outcome,count=0)=>client.query(`INSERT INTO users.dashboard_app_user_access_audit
        (issuer,dashboard_user_id,backend_user_id,target_user_id,action,outcome,contacts_included,result_count)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[identity.issuer,identity.dashboardUserId,reviewer?.backend_user_id??null,target??null,action,outcome,contacts,count]);
      if(!allowed){await audit('DENIED');return {error:fail(403,'FORBIDDEN','Read permission is required.')};}
      if(target){const {rows}=await client.query('SELECT id FROM auth.users WHERE id=$1',[target]);
        if(!rows.length){await audit('NOT_FOUND');return {error:fail(404,'NOT_FOUND','App user not found.')};}}
      let data;
      if(action==='LIST'){
        const search=query.search?.replace(/[\\%_]/g,'\\$&');
        const {rows}=await client.query(`SELECT ${userFields},u.id,u.created_at::text AS cursor_time,'USER'::text AS kind
          FROM auth.users u LEFT JOIN users.profiles p ON p.user_id=u.id
          WHERE ($1::text IS NULL OR p.username ILIKE '%'||$1||'%' OR p.display_name ILIKE '%'||$1||'%' OR u.id::text=$2)
            AND ($3::text IS NULL OR u.status=$3) AND ($4::boolean IS NULL OR COALESCE(p.is_verified,false)=$4)
            AND ($5::timestamptz IS NULL OR u.created_at>=($5::timestamptz AT TIME ZONE 'UTC'))
            AND ($6::timestamptz IS NULL OR u.created_at<=($6::timestamptz AT TIME ZONE 'UTC'))
            AND ($7::timestamp IS NULL OR (u.created_at,u.id)<($7::timestamp,$8::uuid))
          ORDER BY u.created_at DESC,u.id DESC LIMIT $9`,[search??null,query.search??null,query.status??null,query.isVerified??null,
          query.createdFrom??null,query.createdTo??null,after?.createdAt??null,after?.id??null,query.limit+1]);
        const page=paginate(rows,query.limit,key);data={users:page.items.map(({id,...u})=>u),pagination:page.pagination};
      }else if(action==='OVERVIEW'){
        const {rows:[user]}=await client.query(`SELECT ${userFields},p.bio,p.city_id AS "cityId",p.country_id AS "countryId",
          (SELECT count(*)::int FROM explore.posts x WHERE x.user_id=u.id AND x.deleted_at IS NULL) AS "postsCount",
          (SELECT count(*)::int FROM itinerary.itineraries x WHERE x.created_by=u.id AND x.deleted_at IS NULL) AS "itinerariesCount",
          (SELECT count(*)::int FROM itinerary.visited_city_drafts x WHERE x.user_id=u.id AND x.itinerary_id IS NULL) AS "visitedDraftsCount"
          ${contacts?',p.email,p.email_verified_at AS "emailVerifiedAt",p.phone,p.phone_verified_at AS "phoneVerifiedAt"':''}
          FROM auth.users u LEFT JOIN users.profiles p ON p.user_id=u.id WHERE u.id=$1`,[target]);
        data={user,permissions:{contacts:contacts,posts:reviewer.permissions.includes('users:posts:read'),itineraries:reviewer.permissions.includes('users:itineraries:read')}};
      }else if(action==='POSTS'){
        const {rows}=await client.query(`SELECT x.id,x.caption,x.post_type AS "postType",x.visibility,x.created_at AS "createdAt",
          x.updated_at AS "updatedAt",x.deleted_at AS "deletedAt",x.place_id AS "placeId",x.city_id AS "cityId",
          x.created_at::text AS cursor_time,'POST'::text AS kind,
          (SELECT count(*)::int FROM explore.post_likes l WHERE l.post_id=x.id) AS "reactionsCount",
          COALESCE((SELECT jsonb_agg(jsonb_build_object('assetId',a.id,'mimeType',a.mime_type,'isPublic',a.is_public) ORDER BY pa.display_order)
            FROM explore.post_assets pa JOIN media.assets a ON a.id=pa.asset_id AND a.deleted_at IS NULL WHERE pa.post_id=x.id),'[]'::jsonb) AS assets
          FROM explore.posts x WHERE x.user_id=$1 AND ($2 OR x.deleted_at IS NULL)
          AND ($3::timestamp IS NULL OR (x.created_at,x.id)<($3::timestamp,$4::uuid))
          ORDER BY x.created_at DESC,x.id DESC LIMIT $5`,[target,query.includeDeleted==='true',after?.createdAt??null,after?.id??null,query.limit+1]);
        const page=paginate(rows,query.limit,key);data={posts:page.items,pagination:page.pagination};
      }else{
        const {rows}=await client.query(`WITH items AS (
          SELECT id,title,duration_days AS "durationDays",visibility,trip_status AS status,ai_generated AS "aiGenerated",
            created_at AT TIME ZONE 'UTC' AS created_at,updated_at AT TIME ZONE 'UTC' AS "updatedAt",deleted_at AT TIME ZONE 'UTC' AS "deletedAt",
            'ITINERARY'::text AS kind,NULL::uuid AS "cityId",NULL::int AS "attractionsCount"
          FROM itinerary.itineraries WHERE created_by=$1 AND ($2 OR deleted_at IS NULL)
          UNION ALL
          SELECT id,title,NULL,NULL,'draft',false,created_at,updated_at,NULL,'VISITED_CITY_DRAFT',city_id,jsonb_array_length(attractions)
          FROM itinerary.visited_city_drafts WHERE user_id=$1 AND itinerary_id IS NULL
        ) SELECT *,created_at AS "createdAt",created_at::text AS cursor_time FROM items
          WHERE ($3::timestamptz IS NULL OR (created_at,id,kind)<($3::timestamptz,$4::uuid,$5::text))
          ORDER BY created_at DESC,id DESC,kind DESC LIMIT $6`,[target,query.includeDeleted==='true',after?.createdAt??null,after?.id??null,after?.kind??null,query.limit+1]);
        const page=paginate(rows,query.limit,key);data={itineraries:page.items.map(({created_at,...item})=>item),pagination:page.pagination};
      }
      const count=action==='LIST'?data.users.length:action==='OVERVIEW'?1:action==='POSTS'?data.posts.length:data.itineraries.length;
      await audit('SUCCESS',count);return {data};
    });
    if(result.error)throw result.error;return result.data;
  }};
}
export default createDashboardAppUsersRepository();
