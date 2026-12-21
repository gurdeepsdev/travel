import Database from '../../../database/database-manager.js';
import AppError from '../../../core/errors/app-error.js';

export async function assertAccountAllowed(userId,client=Database){
  const {rows:[restriction]}=await client.query(`SELECT kind FROM users.account_moderation_restrictions
    WHERE user_id=$1 AND (expires_at IS NULL OR expires_at>clock_timestamp())`,[userId]);
  if(restriction)throw new AppError({statusCode:403,code:'AUTH.ACCOUNT_RESTRICTED',message:'Account access is restricted.'});
}
export async function withAccountAccess(userId,callback){
  return Database.transaction(async client=>{
    // Serialize issuance/refresh with moderation, without changing unrestricted account status.
    await client.query('SELECT id FROM auth.users WHERE id=$1 FOR SHARE',[userId]);
    await assertAccountAllowed(userId,client);
    return callback(client);
  });
}
