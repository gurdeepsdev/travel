import Database from '../../../database/database-manager.js';
import AppError from '../../../core/errors/app-error.js';
import provider from './profile-email.provider.js';

const error=(code,message,statusCode)=>new AppError({code:`USER.${code}`,message,statusCode});
const invalid=()=>error('EMAIL_OTP_INVALID','Email verification code is invalid, expired or unavailable.',400);
async function lockUser(client,userId) {
  const {rows}=await client.query(`SELECT p.email FROM users.profiles p
    JOIN auth.users u ON u.id=p.user_id
    WHERE p.user_id=$1 AND p.deleted_at IS NULL AND u.status='ACTIVE' FOR UPDATE OF p`,[userId]);
  if(!rows.length)throw error('NOT_FOUND','Active profile is unavailable.',404);
  return rows[0];
}
async function checkEmail(client,userId,email) {
  const {rows}=await client.query(`SELECT 1 FROM users.profiles
    WHERE lower(email)=$1 AND user_id<>$2 LIMIT 1`,[email,userId]);
  if(rows.length)throw error('EMAIL_UNAVAILABLE','Email is unavailable.',409);
}

export function createProfileEmailService({database=Database,delivery=provider}={}) {
  return {
    async send(userId,email) {
      delivery.assertConfigured();
      return database.transaction(async client=>{
        const current=await lockUser(client,userId);
        if(current.email?.toLowerCase()===email)throw error('EMAIL_ALREADY_VERIFIED','Email is already verified.',409);
        await checkEmail(client,userId,email);
        const {rows:[rate]}=await client.query(`SELECT count(*)::int AS count,
          COALESCE(bool_or(created_at>clock_timestamp()-interval '60 seconds'),false) AS recent
          FROM users.profile_email_challenges WHERE user_id=$1 AND created_at>clock_timestamp()-interval '1 hour'`,[userId]);
        if(rate.recent||rate.count>=5)throw error('EMAIL_OTP_RATE_LIMITED','Please wait before requesting another email code.',429);
        const sent=await delivery.send(email);
        const {rows:[challenge]}=await client.query(`INSERT INTO users.profile_email_challenges
          (user_id,email,provider_reference,expires_at)
          VALUES($1,$2,$3,LEAST($4::timestamptz,clock_timestamp()+interval '5 minutes'))
          RETURNING id,expires_at`,[userId,email,sent.reference,sent.expiresAt]);
        // Supersede old codes only after a successful send; profile email is never updated here.
        await client.query(`UPDATE users.profile_email_challenges SET consumed_at=clock_timestamp()
          WHERE user_id=$1 AND id<>$2 AND consumed_at IS NULL`,[userId,challenge.id]);
        return {challengeId:challenge.id,email,expiresAt:challenge.expires_at,resendAfterSeconds:60};
      });
    },
    async verify(userId,{challengeId,email,otp}) {
      delivery.assertConfigured();
      let outcome;
      try {
        outcome=await database.transaction(async client=>{
          await lockUser(client,userId);
          const {rows:[challenge]}=await client.query(`SELECT *,expires_at>clock_timestamp() AS unexpired
            FROM users.profile_email_challenges WHERE id=$1 AND user_id=$2 AND email=$3 FOR UPDATE`,[challengeId,userId,email]);
          if(!challenge||challenge.consumed_at||!challenge.unexpired||challenge.attempts>=5)return {invalid:true};
          await checkEmail(client,userId,email);
          const valid=await delivery.verify(challenge.provider_reference,otp);
          const {rows:[attempt]}=await client.query(`UPDATE users.profile_email_challenges
            SET attempts=attempts+1 WHERE id=$1 RETURNING expires_at>clock_timestamp() AS unexpired`,[challengeId]);
          // Return failures so the attempt counter commits rather than rolling back.
          if(!valid||!attempt.unexpired)return {invalid:true};
          const {rows:[profile]}=await client.query(`UPDATE users.profiles SET email=$2,
            email_verified_at=clock_timestamp(),updated_at=clock_timestamp()
            WHERE user_id=$1 RETURNING email,email_verified_at`,[userId,email]);
          await client.query(`UPDATE users.profile_email_challenges SET consumed_at=clock_timestamp()
            WHERE user_id=$1 AND consumed_at IS NULL`,[userId]);
          return {email:profile.email,emailVerified:true,emailVerifiedAt:profile.email_verified_at};
        });
      } catch(cause) {
        if(cause.code==='23505'&&cause.constraint==='idx_profiles_verified_email')
          throw error('EMAIL_UNAVAILABLE','Email is unavailable.',409);
        throw cause;
      }
      if(outcome.invalid)throw invalid();
      return outcome;
    },
  };
}
export default createProfileEmailService();
