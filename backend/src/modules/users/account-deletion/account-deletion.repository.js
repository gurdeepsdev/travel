import Database from '../../../database/database-manager.js';
import AppError from '../../../core/errors/app-error.js';
import {decodeCursor,encodeCursor} from '../../../shared/utils/cursor.js';

const fail=(code,message,statusCode,details=null)=>new AppError({code:`ACCOUNT_DELETION.${code}`,message,statusCode,details});
const fields=(row,admin=false)=>({id:row.id,userId:row.user_id,reasonCode:row.reason_code,message:row.message,
  status:row.status,accountDeleted:false,createdAt:row.created_at,updatedAt:row.updated_at,
  review:row.reviewed_at?{message:row.review_message,reviewedAt:row.reviewed_at,
    ...(admin?{reviewerId:row.reviewed_by,dashboardIssuer:row.dashboard_issuer,dashboardUserId:row.dashboard_user_id}:{})}:null,
  ...(admin?{user:{id:row.user_id,username:row.username??null,displayName:row.display_name??null}}:{})});

export function createAccountDeletionRepository(database=Database) {
  return {
    async create(userId,{reasonCode,message}) {
      return database.transaction(async client=>{
        const {rows:[user]}=await client.query("SELECT id FROM auth.users WHERE id=$1 AND status='ACTIVE' FOR UPDATE",[userId]);
        if(!user)throw fail('USER_UNAVAILABLE','Active user is unavailable.',404);
        const {rows:[existing]}=await client.query("SELECT id FROM users.account_deletion_requests WHERE user_id=$1 AND status='PENDING'",[userId]);
        if(existing)throw fail('PENDING_EXISTS','An account deletion request is already pending.',409,{requestId:existing.id});
        const {rows:[count]}=await client.query("SELECT count(*)::int AS total FROM users.account_deletion_requests WHERE user_id=$1 AND created_at>clock_timestamp()-interval '24 hours'",[userId]);
        if(count.total>=3)throw fail('RATE_LIMITED','Account deletion request limit reached. Please try later.',429);
        const {rows:[row]}=await client.query(`INSERT INTO users.account_deletion_requests(user_id,reason_code,message)
          VALUES($1,$2,$3) RETURNING *`,[userId,reasonCode,message]);
        return {request:fields(row)};
      });
    },
    async list({userId=null,status,limit=20,cursor,admin=false}) {
      const after=decodeCursor(cursor);
      const {rows}=await database.query(`SELECT r.*,r.created_at::text AS cursor_time,p.username,p.display_name
        FROM users.account_deletion_requests r
        LEFT JOIN users.profiles p ON p.user_id=r.user_id AND p.deleted_at IS NULL
        WHERE ($1::uuid IS NULL OR r.user_id=$1) AND ($2::text IS NULL OR r.status=$2)
        AND ($3::timestamptz IS NULL OR (r.created_at,r.id)<($3::timestamptz,$4::uuid))
        ORDER BY r.created_at DESC,r.id DESC LIMIT $5`,[userId,status??null,after?.createdAt??null,after?.id??null,limit+1]);
      const page=rows.slice(0,limit),last=page.at(-1),hasMore=rows.length>limit;
      return {requests:page.map(row=>fields(row,admin)),pagination:{hasMore,
        nextCursor:hasMore?encodeCursor({createdAt:last.cursor_time,id:last.id}):null}};
    },
    async review({id,reviewerId,decision,message,dashboardReviewer}) {
      return database.transaction(async client=>{
        const {rows:[reviewer]}=await client.query("SELECT id FROM auth.users WHERE id=$1 AND status='ACTIVE'",[reviewerId]);
        if(!reviewer)throw fail('FORBIDDEN','Active review administrator is required.',403);
        const {rows:[row]}=await client.query('SELECT * FROM users.account_deletion_requests WHERE id=$1 FOR UPDATE',[id]);
        if(!row)throw fail('NOT_FOUND','Account deletion request not found.',404);
        if(row.user_id===reviewerId)throw fail('SELF_REVIEW','You cannot review your own request.',403);
        if(row.status!=='PENDING') {
          if(row.status===decision&&row.review_message===message)return {request:fields(row,true),updated:false};
          throw fail('ALREADY_REVIEWED','Account deletion request has already been reviewed.',409);
        }
        // This transaction only records a decision. It never changes account status, data or sessions.
        const {rows:[updated]}=await client.query(`UPDATE users.account_deletion_requests SET status=$2,
          review_message=$3,reviewed_by=$4,dashboard_issuer=$5,dashboard_user_id=$6,
          reviewed_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=$1 RETURNING *`,
        [id,decision,message,reviewerId,dashboardReviewer?.issuer??null,dashboardReviewer?.userId??null]);
        return {request:fields(updated,true),updated:true};
      });
    },
  };
}
export default createAccountDeletionRepository();
