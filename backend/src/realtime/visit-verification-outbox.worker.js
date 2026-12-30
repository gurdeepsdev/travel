import Database from '../database/database-manager.js';
import logger from '../core/logger/logger.js';
import {emitUserEvent} from './realtime-server.js';

let timer,busy=false;

export async function processVisitVerificationOutbox(emit=emitUserEvent) {
  if(busy){return;}
  busy=true;
  try {
    await Database.transaction(async client=>{
      const {rows}=await client.query(`SELECT o.id,o.user_id,o.attempts,r.id AS review_id,
        r.submission_id,r.decision,r.created_at AS reviewed_at,u.status AS user_status,
        v.collections_id,c.city_id,v.place_id,
        (r.target_type='PLACE' AND r.user_id=o.user_id AND v.user_id=o.user_id
          AND c.user_id=o.user_id AND v.verification_asset_id=r.evidence_asset_id
          AND v.verification_status=r.decision) AS current_review
        FROM users.visit_verification_event_outbox o
        JOIN users.visit_verification_reviews r ON r.id=o.review_id
        JOIN auth.users u ON u.id=o.user_id
        LEFT JOIN users.visited_places v ON v.id=r.submission_id
        LEFT JOIN users.collection c ON c.id=v.collections_id
        WHERE o.completed_at IS NULL AND o.next_attempt_at<=clock_timestamp()
        ORDER BY o.id LIMIT 50 FOR UPDATE OF o SKIP LOCKED`);
      for(const row of rows) {
        const outcome=row.user_status!=='ACTIVE'?'INACTIVE':!row.current_review?'SUPERSEDED':'DISPATCHED';
        if(outcome==='DISPATCHED') {
          try {
            await emit(row.user_id,'visit.verification.updated',{
              eventId:String(row.id),reviewId:row.review_id,targetType:'PLACE',
              verificationId:row.submission_id,status:row.decision,
              reviewedAt:new Date(row.reviewed_at).toISOString(),
              collectionId:row.collections_id,cityId:row.city_id,placeId:row.place_id,
            });
          } catch {
            await client.query(`UPDATE users.visit_verification_event_outbox SET attempts=attempts+1,
              next_attempt_at=clock_timestamp()+($2::int*INTERVAL '1 second') WHERE id=$1`,
            [row.id,Math.min(300,2**Math.min(row.attempts+1,9))]);
            logger.warn({eventId:String(row.id)},'Visit verification realtime dispatch deferred.');
            continue;
          }
        }
        await client.query(`UPDATE users.visit_verification_event_outbox
          SET completed_at=clock_timestamp(),attempts=attempts+1,outcome=$2 WHERE id=$1`,[row.id,outcome]);
      }
      await client.query(`DELETE FROM users.visit_verification_event_outbox WHERE id IN
        (SELECT id FROM users.visit_verification_event_outbox
          WHERE completed_at<clock_timestamp()-INTERVAL '7 days' LIMIT 500)`);
    });
  } catch {
    logger.error('Visit verification outbox processing failed.');
  } finally {busy=false;}
}

export function startVisitVerificationOutboxWorker(){
  if(!timer){timer=setInterval(()=>void processVisitVerificationOutbox(),1000);timer.unref();}
}
export function stopVisitVerificationOutboxWorker(){clearInterval(timer);timer=undefined;}
