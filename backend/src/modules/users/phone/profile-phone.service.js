import {normalizePhone} from './profile-phone.validation.js';
import Database from '../../../database/database-manager.js';
import AppError from '../../../core/errors/app-error.js';
import provider from './profile-phone.provider.js';

const error=(code,message,statusCode)=>new AppError({code:`USER.${code}`,message,statusCode});
const invalid=()=>error('PHONE_OTP_INVALID','Phone verification code is invalid, expired or unavailable.',400);
async function lockUser(client,userId) {
  const {rows}=await client.query(`SELECT p.phone FROM users.profiles p
    JOIN auth.users u ON u.id=p.user_id
    WHERE p.user_id=$1 AND p.deleted_at IS NULL AND u.status='ACTIVE' FOR UPDATE OF p`,[userId]);
  if(!rows.length)throw error('NOT_FOUND','Active profile is unavailable.',404);
  return rows[0];
}
async function checkPhone(client,userId,phone) {
  const {rows}=await client.query(`SELECT 1 FROM users.profiles
    WHERE phone=$1 AND user_id<>$2 LIMIT 1`,[phone,userId]);
  if(rows.length)throw error('PHONE_UNAVAILABLE','Phone is unavailable.',409);
}

export function createProfilePhoneService({database=Database,delivery=provider}={}) {
  return {
    async send(userId,phone) {
      phone=normalizePhone(phone);
      if(!phone)throw error('PHONE_INVALID','A valid phone number is required.',400);
      delivery.assertConfigured();
      return database.transaction(async client=>{
        const current=await lockUser(client,userId);
        if(current.phone===phone)throw error('PHONE_ALREADY_VERIFIED','Phone is already verified.',409);
        await checkPhone(client,userId,phone);
        const {rows:[rate]}=await client.query(`SELECT count(*)::int AS count,
          COALESCE(bool_or(created_at>clock_timestamp()-interval '60 seconds'),false) AS recent
          FROM users.profile_phone_challenges WHERE user_id=$1 AND created_at>clock_timestamp()-interval '1 hour'`,[userId]);
        if(rate.recent||rate.count>=5)throw error('PHONE_OTP_RATE_LIMITED','Please wait before requesting another phone code.',429);
        const sent=await delivery.send(phone);
        const {rows:[challenge]}=await client.query(`INSERT INTO users.profile_phone_challenges
          (user_id,phone,provider_reference,expires_at)
          VALUES($1,$2,$3,LEAST($4::timestamptz,clock_timestamp()+interval '5 minutes'))
          RETURNING id,expires_at`,[userId,phone,sent.reference,sent.expiresAt]);
        // Supersede old codes only after a successful send; profile phone is never updated here.
        await client.query(`UPDATE users.profile_phone_challenges SET consumed_at=clock_timestamp()
          WHERE user_id=$1 AND id<>$2 AND consumed_at IS NULL`,[userId,challenge.id]);
        return {challengeId:challenge.id,phone,expiresAt:challenge.expires_at,resendAfterSeconds:60};
      });
    },
    async verify(userId,{challengeId,phone,otp}) {
      phone=normalizePhone(phone);
      if(!phone)throw invalid();
      delivery.assertConfigured();
      let outcome;
      try {
        outcome=await database.transaction(async client=>{
          await lockUser(client,userId);
          const {rows:[challenge]}=await client.query(`SELECT *,expires_at>clock_timestamp() AS unexpired
            FROM users.profile_phone_challenges WHERE id=$1 AND user_id=$2 AND phone=$3 FOR UPDATE`,[challengeId,userId,phone]);
          if(!challenge||challenge.consumed_at||!challenge.unexpired||challenge.attempts>=5)return {invalid:true};
          await checkPhone(client,userId,phone);
          const valid=await delivery.verify(challenge.provider_reference,otp);
          const {rows:[attempt]}=await client.query(`UPDATE users.profile_phone_challenges
            SET attempts=attempts+1 WHERE id=$1 RETURNING expires_at>clock_timestamp() AS unexpired`,[challengeId]);
          // Return failures so the attempt counter commits rather than rolling back.
          if(!valid||!attempt.unexpired)return {invalid:true};
          const {rows:[profile]}=await client.query(`UPDATE users.profiles SET phone=$2,
            phone_verified_at=clock_timestamp(),updated_at=clock_timestamp()
            WHERE user_id=$1 RETURNING phone,phone_verified_at`,[userId,phone]);
          await client.query(`UPDATE users.profile_phone_challenges SET consumed_at=clock_timestamp()
            WHERE user_id=$1 AND consumed_at IS NULL`,[userId]);
          return {phone:profile.phone,phoneVerified:true,phoneVerifiedAt:profile.phone_verified_at};
        });
      } catch(cause) {
        if(cause.code==='23505'&&cause.constraint==='idx_profiles_verified_phone')
          throw error('PHONE_UNAVAILABLE','Phone is unavailable.',409);
        throw cause;
      }
      if(outcome.invalid)throw invalid();
      return outcome;
    },
  };
}
export default createProfilePhoneService();
