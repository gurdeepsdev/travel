import {jest} from '@jest/globals';
import {readFileSync} from 'node:fs';
import yaml from 'js-yaml';
import {notificationNavigation,notificationPushMetadata} from '../../../src/modules/notifications/notification-navigation.js';
import {notificationPushCopy} from '../../../src/modules/notifications/notification-copy.js';
import {notificationDeliveryAllowed} from '../../../src/modules/notifications/notification-delivery-access.js';
const id='11111111-1111-4111-8111-111111111111',review='22222222-2222-4222-8222-222222222222';
test.each(['GROUP_MEMBER_JOINED','COMMUNITY_MEMBER_JOINED'])('%s renders joined action, never a new message',type=>{
  const copy=notificationPushCopy({type,actor:{displayName:'Sparsh'}});
  expect(copy.title).toBe('Joined successfully');expect(copy.body).toMatch(/Sparsh joined/);expect(copy.body).not.toContain('message');
});
test('join request includes actionable request ID and never routes via actor profile',()=>{
  expect(notificationPushMetadata({type:'COMMUNITY_JOIN_REQUEST_RECEIVED',event_key:`community-join-request:${review}:received`,
    actor_id:review,target:{type:'COMMUNITY',id}})).toMatchObject({navigationScreen:'COMMUNITY_JOIN_REQUESTS',communityId:id,requestId:review,
    deepLink:`https://artictern.com/community/${id}/requests/${review}`});
});
test.each(['PLACE_PHOTO_VERIFIED','PLACE_PHOTO_REJECTED'])('%s opens the owned verification and excludes evidence/admin data',type=>{
  const row={type,event_key:`visit-review:${review}:${id}`,target:{type:'PLACE',id},actor_id:null};
  expect(notificationNavigation(row)).toMatchObject({screen:'VISIT_VERIFICATION',params:{placeId:id,verificationId:review}});
  expect(notificationPushCopy(row).body).not.toMatch(/https|admin|evidence/i);
});
test.each(['GROUP_MEMBER_JOINED','COMMUNITY_MEMBER_JOINED','COMMUNITY_JOIN_REQUEST_RECEIVED'])('%s rechecks mutable access and suppresses revoked access',async type=>{
  const query=jest.fn().mockResolvedValue({rows:[]});
  expect(await notificationDeliveryAllowed({query},{type,user_id:review,target:{id},event_key:`community-join-request:${review}:received`})).toBe(false);
  expect(query).toHaveBeenCalledTimes(1);
});
test('malformed verification and chat source keys fail closed without issuing casts',async()=>{
  const query=jest.fn();
  expect(await notificationDeliveryAllowed({query},{type:'PLACE_PHOTO_VERIFIED',event_key:'visit-review:bad',target:{id}})).toBe(false);
  expect(await notificationDeliveryAllowed({query},{category:'CHAT',event_key:'chat-message:bad',target:{id}})).toBe(false);
  expect(query).not.toHaveBeenCalled();
});
test.each(['today-apis.yaml','today-apis.bundle.yaml'])('%s documents authenticated presence and notification destinations',file=>{
  const spec=yaml.load(readFileSync(new URL(`../../../${file}`,import.meta.url),'utf8'));
  const operation=spec.paths['/chat/conversations/{conversationId}/presence'].put;
  expect(operation.security).toEqual([{bearerAuth:[]}]);
  expect(operation.requestBody.content['application/json'].schema.properties.active.type).toBe('boolean');
  expect(spec.components.schemas.AppNotification.properties.navigation.properties.screen.enum)
    .toEqual(expect.arrayContaining(['CHAT','COMMUNITY_INVITATIONS','COMMUNITY_JOIN_REQUESTS','VISIT_VERIFICATION']));
});
