import {randomBytes} from 'node:crypto';
import Database from '../../../database/database-manager.js';
import AppError from '../../../core/errors/app-error.js';
export const shareError=(statusCode,code,message)=>new AppError({statusCode,code:`LINGUA_SHARE.${code}`,message});
const fields=row=>({token:row.token,languageName:row.language_name,lessonTitle:row.lesson_title,
  score:{correctCount:row.correct_count,questionCount:row.question_count,percentage:Number((row.correct_count/row.question_count*100).toFixed(2))},
  expiresAt:row.expires_at});
export function createScoreShareRepository(database=Database){return {
  async manage(userId,attemptId,action){
    const result=await database.transaction(async client=>{
      await client.query("SET LOCAL lock_timeout='5s'");await client.query("SET LOCAL statement_timeout='10s'");
      const audit=(operation,outcome)=>client.query('INSERT INTO lingua.score_share_audit(actor_user_id,attempt_id,action,outcome) VALUES($1,$2,$3,$4)',[userId,attemptId,operation,outcome]);
      const reject=async(status,code,message,outcome)=>{await audit(action,outcome);return {error:shareError(status,code,message)};};
      const {rows:[user]}=await client.query('SELECT id,status FROM auth.users WHERE id=$1 FOR UPDATE',[userId]);
      const {rows:restrictions}=await client.query(`SELECT 1 FROM users.account_moderation_restrictions WHERE user_id=$1 AND (expires_at IS NULL OR expires_at>clock_timestamp())`,[userId]);
      if(!user||user.status!=='ACTIVE'||restrictions.length)return reject(403,'ACCOUNT_UNAVAILABLE','Active unrestricted account required.','DENIED');
      const {rows:[attempt]}=await client.query(`SELECT a.*,l.title AS lesson_title,g.name AS language_name FROM lingua.attempts a
        JOIN lingua.lessons l ON l.id=a.lesson_id JOIN lingua.languages g ON g.id=l.language_id
        WHERE a.id=$1 AND a.user_id=$2 FOR UPDATE OF a`,[attemptId,userId]);
      if(!attempt)return reject(404,'NOT_FOUND','Attempt not found.','NOT_FOUND');
      if(action==='REVOKE'){
        const removed=await client.query('UPDATE lingua.score_shares SET revoked_at=clock_timestamp() WHERE attempt_id=$1 AND revoked_at IS NULL',[attemptId]);
        await audit('REVOKE','SUCCESS');return {data:{revoked:removed.rowCount>0}};
      }
      if(attempt.status!=='COMPLETED')return reject(422,'ATTEMPT_INCOMPLETE','Complete the attempt before sharing its score.','INCOMPLETE');
      const {rows:[existing]}=await client.query('SELECT * FROM lingua.score_shares WHERE attempt_id=$1 AND revoked_at IS NULL AND expires_at>clock_timestamp()',[attemptId]);
      if(existing){await audit('REUSE','SUCCESS');return {data:{share:fields(existing),created:false}};}
      const {rows:[rate]}=await client.query(`SELECT count(*)::int AS count FROM lingua.score_share_audit WHERE actor_user_id=$1 AND action='CREATE'
        AND outcome='SUCCESS' AND created_at>clock_timestamp()-interval '1 hour'`,[userId]);
      if(rate.count>=20)return reject(429,'RATE_LIMITED','Score share creation limit reached. Please try later.','RATE_LIMITED');
      const {rows:[row]}=await client.query(`INSERT INTO lingua.score_shares(attempt_id,token,language_name,lesson_title,correct_count,question_count,completed_at,expires_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,clock_timestamp()+interval '30 days')
        ON CONFLICT(attempt_id) DO UPDATE SET token=EXCLUDED.token,language_name=EXCLUDED.language_name,lesson_title=EXCLUDED.lesson_title,
        correct_count=EXCLUDED.correct_count,question_count=EXCLUDED.question_count,completed_at=EXCLUDED.completed_at,created_at=clock_timestamp(),expires_at=EXCLUDED.expires_at,revoked_at=NULL RETURNING *`,
        [attemptId,randomBytes(32).toString('base64url'),attempt.language_name,attempt.lesson_title,attempt.correct_count,attempt.question_count,attempt.completed_at]);
      await audit('CREATE','SUCCESS');return {data:{share:fields(row),created:true}};
    });
    if(result.error)throw result.error;return result.data;
  },
  async publicShare(token){
    const {rows:[row]}=await database.query(`SELECT s.token,s.language_name,s.lesson_title,s.correct_count,s.question_count,s.expires_at
      FROM lingua.score_shares s JOIN lingua.attempts a ON a.id=s.attempt_id AND a.status='COMPLETED'
      JOIN auth.users u ON u.id=a.user_id AND u.status='ACTIVE'
      WHERE s.token=$1 AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
      AND NOT EXISTS(SELECT 1 FROM users.account_moderation_restrictions r WHERE r.user_id=u.id AND (r.expires_at IS NULL OR r.expires_at>clock_timestamp()))`,[token]);
    if(!row)throw shareError(404,'NOT_FOUND','Score share is unavailable.');return fields(row);
  },
};}
export default createScoreShareRepository();
