import {Router} from 'express';
import Auth from '../../../middleware/auth.middleware.js';
import validate from '../../../middleware/validate.middleware.js';
import Response from '../../../core/response/index.js';
import Database from '../../../database/database-manager.js';
import AppError from '../../../core/errors/app-error.js';
import {submissionSchema} from './validation.js';
const error=(statusCode,message)=>new AppError({statusCode,code:statusCode===429?'REPORT.RATE_LIMITED':'REPORT.TARGET_UNAVAILABLE',message});
export function createEntityReportService(database=Database){return {async submit(userId,type,targetId,input){
  return database.transaction(async client=>{
    const {rows:users}=await client.query("SELECT id FROM auth.users WHERE id=$1 AND status='ACTIVE' FOR UPDATE",[userId]);
    if(!users.length)throw error(404,'Active account is unavailable.');
    const sql=type==='GROUP'?`SELECT g.id FROM groups.groups g JOIN groups.group_members m ON m.group_id=g.id
      WHERE g.id=$1 AND g.deleted_at IS NULL AND g.status='ACTIVE' AND m.user_id=$2 AND m.status='ACTIVE' FOR SHARE OF g,m`
      :`SELECT c.id FROM community.communities c JOIN community.community_members m ON m.community_id=c.id
      WHERE c.id=$1 AND c.deleted_at IS NULL AND m.user_id=$2 AND m.status='ACTIVE'
      AND NOT EXISTS(SELECT 1 FROM community.community_bans b WHERE b.community_id=c.id AND b.banned_user_id=$2) FOR SHARE OF c,m`;
    const {rows}=await client.query(sql,[targetId,userId]);if(!rows.length)throw error(404,'Report target is unavailable.');
    const {rows:[existing]}=await client.query("SELECT id,status FROM users.entity_reports WHERE reporter_id=$1 AND target_type=$2 AND target_id=$3 AND status IN ('PENDING','UNDER_REVIEW')",[userId,type,targetId]);
    if(existing)return {reportId:existing.id,status:existing.status,created:false};
    const {rows:[rate]}=await client.query("SELECT count(*)::int AS count FROM users.entity_reports WHERE reporter_id=$1 AND created_at>clock_timestamp()-interval '1 hour'",[userId]);
    if(rate.count>=20)throw error(429,'Report submission limit reached. Please try later.');
    const {rows:[report]}=await client.query(`INSERT INTO users.entity_reports(reporter_id,target_type,target_id,reason_code,description)
      VALUES($1,$2,$3,$4,$5) RETURNING id,status`,[userId,type,targetId,input.reasonCode,input.description??null]);
    return {reportId:report.id,status:report.status,created:true};
  });
}};}
const service=createEntityReportService(),router=Router();
for(const [path,key,type]of [['/groups/:groupId/reports','groupId','GROUP'],['/communities/:communityId/reports','communityId','COMMUNITY']]){
  router.post(path,Auth.authenticate,validate(submissionSchema(key)),async(req,res,next)=>{
    try{const result=await service.submit(req.user.id,type,req.validated.params[key],req.validated.body);
      return result.created?Response.created(res,result,'Report submitted successfully.'):Response.success(res,result,'Pending report already exists.');
    }catch(error){next(error);}
  });
}
export default router;
