import Notifications from './notification.repository.js';

export async function notifyAction(client,input){
  if(input.userId===input.actorId){return;}
  const {rows}=await client.query(`SELECT p.user_id FROM users.profiles p
    WHERE p.user_id=$1 AND p.deleted_at IS NULL AND NOT EXISTS(
      SELECT 1 FROM users.blocked_users b WHERE
      (b.user_id=$1 AND b.blocked_user_id=$2) OR (b.user_id=$2 AND b.blocked_user_id=$1))`,
  [input.userId,input.actorId??null]);
  if(rows.length){return Notifications.createInTransaction(client,input);}
}
