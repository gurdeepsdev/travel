import {notificationNavigation,notificationPushMetadata} from '../../../src/modules/notifications/notification-navigation.js';
const id='11111111-1111-4111-8111-111111111111';
const row=(type,event='POST_REACTION_RECEIVED')=>({type:event,target:{type,id}});
test.each([['POST','post','POST','postId'],['ITINERARY','itinerary','ITINERARY','itineraryId'],['COMMUNITY','community','COMMUNITY','communityId'],['GROUP','group','GROUP','groupId'],['CONVERSATION','chat','CHAT','conversationId']])('%s uses canonical HTTPS navigation', (type,path,screen,key)=>{
  expect(notificationNavigation(row(type))).toEqual({deepLink:`https://artictern.com/${path}/${id}`,screen,params:{[key]:id}});
});
test('profile links encode current username and retain stable user ID',()=>{
  expect(notificationNavigation(row('USER'),{username:'name /?#'})).toEqual({deepLink:'https://artictern.com/u/name%20%2F%3F%23',screen:'USER_PROFILE',params:{userId:id,username:'name /?#'}});
  expect(notificationNavigation(row('USER'))).toEqual({deepLink:null,screen:'NOTIFICATIONS',params:{userId:id}});
});
test('group invitation targets pending invitations, not member-only detail',()=>{
  expect(notificationNavigation({...row('GROUP','GROUP_INVITATION_RECEIVED'),event_key:`group-invitation:${id}:received`})).toEqual({deepLink:`https://artictern.com/group/${id}`,screen:'GROUP_INVITATIONS',params:{groupId:id,invitationId:id}});
});
test('community invitation routes to recipient invitations with community and invitation IDs',()=>{
  const n={...row('COMMUNITY','COMMUNITY_INVITATION_RECEIVED'),event_key:`community-invitation:${id}:received`};
  expect(notificationNavigation(n)).toEqual({deepLink:`https://artictern.com/community/${id}/invitations/${id}`,screen:'COMMUNITY_INVITATIONS',params:{communityId:id,invitationId:id}});
  expect(notificationPushMetadata(n)).toEqual({deepLink:`https://artictern.com/community/${id}/invitations/${id}`,navigationScreen:'COMMUNITY_INVITATIONS',communityId:id,invitationId:id});
});
test('chat uses actual group/community IDs rather than conversation UUID as group ID',()=>{
  expect(notificationNavigation(row('CONVERSATION'),null,{group_id:'group'})).toMatchObject({screen:'CHAT',deepLink:`https://artictern.com/chat/${id}`,params:{conversationId:id,groupId:'group'}});
  expect(notificationNavigation(row('CONVERSATION'),null,{community_id:'community'})).toMatchObject({screen:'CHAT',deepLink:`https://artictern.com/chat/${id}`,params:{communityId:'community'}});
});
test.each(['COMMENT','EXPENSE','PLACE','DOCUMENT','SUPPORT'])('%s without an approved URL retains ID and safe fallback',type=>{
  expect(notificationNavigation(row(type))).toMatchObject({deepLink:null,screen:'NOTIFICATIONS'});
  expect(Object.values(notificationNavigation(row(type)).params)).toEqual([id]);
});
test('push metadata is string-only, bounded and excludes private actor fields',()=>{
  const data=notificationPushMetadata({...row('POST'),actor_id:id,actor:{username:'tester',displayName:'Test User',email:'private',token:'secret',profilePhoto:{url:'private'}}});
  expect(data).toEqual({deepLink:`https://artictern.com/post/${id}`,navigationScreen:'POST',postId:id,actorId:id,actorUsername:'tester',actorDisplayName:'Test User'});
  expect(Object.values(data).every(v=>typeof v==='string')).toBe(true);
});
test('comment navigation uses verified parent post and optional parent comment context without inventing comment URLs',()=>{
  const postId='22222222-2222-4222-8222-222222222222',parentId='33333333-3333-4333-8333-333333333333';
  const navigation=notificationNavigation(row('COMMENT','COMMENT_REPLY_RECEIVED'),null,null,{post_id:postId,parent_comment_id:parentId});
  expect(navigation).toEqual({deepLink:`https://artictern.com/post/${postId}`,screen:'POST',params:{commentId:id,postId,parentCommentId:parentId}});
  expect(notificationPushMetadata({...row('COMMENT','COMMENT_REPLY_RECEIVED'),navigation})).toEqual({deepLink:`https://artictern.com/post/${postId}`,navigationScreen:'POST',commentId:id,postId,parentCommentId:parentId});
});
