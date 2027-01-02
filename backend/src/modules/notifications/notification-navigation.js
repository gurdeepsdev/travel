import { notificationTypes } from './notification.types.js';

const origin = 'https://artictern.com';
const link = (path, id) => `${origin}/${path}/${encodeURIComponent(id)}`;

export function notificationNavigation(row, targetUser = null, conversation = null, comment = null) {
  const { type, id } = row.target;
  const params = {};
  let screen = 'NOTIFICATIONS', deepLink = null;
  if (type === 'USER') {
    params.userId = id;
    if (targetUser?.username) {
      params.username = targetUser.username;
      screen = 'USER_PROFILE'; deepLink = link('u', targetUser.username);
    }
  } else if (type === 'POST') {
    params.postId = id; screen = 'POST'; deepLink = link('post', id);
  } else if(type==='COMMENT'){
    params.commentId=id;
    if(comment?.post_id){
      params.postId=comment.post_id;screen='POST';deepLink=link('post',comment.post_id);
      if(comment.parent_comment_id)params.parentCommentId=comment.parent_comment_id;
    }
  } else if (type === 'ITINERARY') {
    params.itineraryId = id; screen = 'ITINERARY'; deepLink = link('itinerary', id);
    if (notificationTypes[row.type]?.category === 'EXPENSES') {
      screen = 'EXPENSE_DASHBOARD'; deepLink = `${link('itinerary', id)}/expenses`;
      const settlement = /^expense:(EXPENSE_SETTLEMENT_(?:CREATED|CONFIRMED|REJECTED|CANCELLED)):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(row.event_key ?? '');
      if (settlement && settlement[1] === row.type) {
        params.settlementId = settlement[2];
        deepLink += `?settlementId=${encodeURIComponent(settlement[2])}`;
      }
    }
  } else if (type === 'COMMUNITY') {
    params.communityId = id; screen = 'COMMUNITY'; deepLink = link('community', id);
    if (row.type === 'COMMUNITY_INVITATION_RECEIVED') {
      screen = 'COMMUNITY_INVITATIONS';
      const invitationId = /^community-invitation:([0-9a-f-]{36}):received$/i.exec(row.event_key ?? '')?.[1];
      if (invitationId) params.invitationId = invitationId;
      deepLink = `${link('community',id)}/invitations${invitationId?`/${encodeURIComponent(invitationId)}`:''}`;
    } else if(row.type==='COMMUNITY_JOIN_REQUEST_RECEIVED') {
      screen='COMMUNITY_JOIN_REQUESTS';
      const requestId=/^community-join-request:([0-9a-f-]{36}):received$/i.exec(row.event_key??'')?.[1];
      if(requestId)params.requestId=requestId;
      deepLink=`${link('community',id)}/requests${requestId?`/${encodeURIComponent(requestId)}`:''}`;
    }
  } else if (type === 'GROUP') {
    params.groupId = id; screen = 'GROUP'; deepLink = link('group', id);
    if (row.type === 'GROUP_INVITATION_RECEIVED') {
      screen = 'GROUP_INVITATIONS';
      const invitationId = /^group-invitation:([0-9a-f-]{36}):received$/i.exec(row.event_key ?? '')?.[1];
      if (invitationId) params.invitationId = invitationId;
    }
  } else if (type === 'CONVERSATION') {
    params.conversationId = id;
    if (conversation?.group_id) {
      params.groupId = conversation.group_id; screen = 'CHAT'; deepLink = link('chat', id);
    } else if (conversation?.community_id) {
      params.communityId = conversation.community_id; screen = 'CHAT'; deepLink = link('chat', id);
    } else { screen = 'CHAT'; deepLink = link('chat', id); }
  } else if(type==='PLACE'&&['PLACE_PHOTO_VERIFIED','PLACE_PHOTO_REJECTED'].includes(row.type)) {
    params.placeId=id;screen='VISIT_VERIFICATION';
    const verificationId=/^visit-review:([0-9a-f-]{36}):/.exec(row.event_key??'')?.[1];
    if(verificationId)params.verificationId=verificationId;
    deepLink=link('visit-verification',verificationId??id);
  } else {
    const key = {COMMENT:'commentId',EXPENSE:'expenseId',PLACE:'placeId',DOCUMENT:'documentId',SUPPORT:'supportId'}[type];
    if (key) params[key] = id;
  }
  return { deepLink, screen, params };
}

// FCM data values must be strings; do not serialize full actor objects or private content.
export function notificationPushMetadata(row) {
  const navigation = row.navigation ?? notificationNavigation(row);
  const data = { navigationScreen: navigation.screen };
  if (navigation.deepLink) data.deepLink = navigation.deepLink;
  Object.assign(data, navigation.params);
  if (row.actor_id) data.actorId = row.actor_id;
  if (row.actor?.username) data.actorUsername = row.actor.username.slice(0,128);
  if (row.actor?.displayName) data.actorDisplayName = row.actor.displayName.slice(0,160);
  return data;
}
