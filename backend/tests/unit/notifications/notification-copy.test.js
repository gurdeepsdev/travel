import {actorName,notificationPushCopy,chatPushCopy,socialNotificationCopy} from '../../../src/modules/notifications/notification-copy.js';
const actor={displayName:' Sparsh ',username:'sparsh',email:'private@example.com'};
test.each([
  ['POST_REACTION_RECEIVED','Sparsh reacted to your post.'],
  ['POST_REPOST_RECEIVED','Sparsh reposted your post.'],
  ['POST_BEEN_THERE_RECEIVED','Sparsh marked Been There on your post.'],
  ['COMMENT_LIKE_RECEIVED','Sparsh liked your comment.'],
  ['POST_TAG_RECEIVED','Sparsh tagged you in a post.'],
  ['SHARED_EXPENSE_ADDED','Sparsh added a shared expense.'],
  ['EXPENSE_SHARE_EDITED','Sparsh updated a shared expense.'],
  ['SHARED_EXPENSE_DELETED','Sparsh removed a shared expense.'],
  ['EXPENSE_SETTLEMENT_CREATED','Sparsh recorded a settlement for your review.'],
  ['EXPENSE_SETTLEMENT_CONFIRMED','Sparsh confirmed your settlement.'],
  ['EXPENSE_SETTLEMENT_REJECTED','Sparsh rejected your settlement.'],
  ['EXPENSE_SETTLEMENT_CANCELLED','Sparsh cancelled a settlement.'],
  ['MANUAL_SETTLE_UP_REMINDER','Sparsh sent you a payment reminder.'],
  ['POST_COMMENT_RECEIVED','Sparsh commented on your post.'],
  ['COMMENT_REPLY_RECEIVED','Sparsh replied to your comment.'],
  ['CONNECTION_REQUEST_RECEIVED','Sparsh sent you a connection request.'],
  ['CONNECTION_REQUEST_ACCEPTED','Sparsh accepted your connection request.'],
  ['GROUP_INVITATION_RECEIVED','Sparsh invited you to a group.'],
  ['COMMUNITY_INVITATION_RECEIVED','Sparsh invited you to a community.'],
])('%s has its own actor/action wording without stored body leakage', (type,body)=>{
  const copy=notificationPushCopy({type,actor,body:'PRIVATE COMMENT OR WRONG REACTION'});
  expect(copy.body).toBe(body);expect(copy.title).toBeTruthy();expect(copy.body).not.toMatch(/PRIVATE|private@example.com/);
});
test.each(['POST','COMMENT'])('mention copy reflects %s without exposing mention text',type=>{
  expect(notificationPushCopy({type:'POST_OR_COMMENT_MENTION_RECEIVED',target:{type},actor}).body).toBe(`Sparsh mentioned you in a ${type.toLowerCase()}.`);
});
test('unknown/non-social events use the existing safe generic push and do not rewrite in-app text',()=>{
  const row={type:'TRIP_COMPLETED',actor,body:'private trip name and balance'};
  expect(notificationPushCopy(row)).toEqual({title:'Artictern',body:'Open Artictern to view your update.'});expect(socialNotificationCopy(row)).toBeNull();
});
test('actor fallback is sanitized and bounded and never falls back to stored body or arbitrary fields',()=>{
  expect(actorName({displayName:' \n\u202e ',username:' sparsh '})).toBe('sparsh');
  expect(actorName(null)).toBe('Someone');expect(actorName({email:'private'})).toBe('Someone');
  expect(actorName({displayName:'Sparsh\nTandon\u202e'})).toBe('Sparsh Tandon');
  expect(actorName({displayName:'x'.repeat(1000)})).toHaveLength(120);
  expect(notificationPushCopy({type:'POST_COMMENT_RECEIVED',actor:null,body:'Hidden name reacted'}).body).toBe('Someone commented on your post.');
});
test.each([
  [{},'Sparsh sent you a message.'],
  [{groupId:'group'},'Sparsh sent a message in your group.'],
  [{communityId:'community'},'Sparsh sent a message in your community.'],
])('chat context uses actor plus safe action, not message excerpts %j', (params,body)=>{
  expect(chatPushCopy({actor,navigation:{params},message_content:'PRIVATE TEXT'})).toEqual({title:'New message',body});
});
