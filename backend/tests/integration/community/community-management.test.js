import { jest } from "@jest/globals";
import pg from "pg";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { userInfo } from "node:os";
import { randomUUID } from "node:crypto";

let directory,pool,owner,member,other,iconId,failEvents=false,failNotifications=false;
const db={query:(...args)=>pool.query(...args),transaction:async fn=>{
  const c=await pool.connect();
  try{await c.query("BEGIN");const result=await fn({query:(sql,args)=>{
    if(failEvents&&sql.includes("INSERT INTO chat.event_outbox"))throw Error("outbox unavailable");
    if(failNotifications&&sql.includes('INSERT INTO notification.event_outbox'))throw Error('notification outbox unavailable');
    return c.query(sql,args);
  }});await c.query("COMMIT");return result;}catch(e){await c.query("ROLLBACK");throw e;}finally{c.release();}
}};
jest.unstable_mockModule("../../../src/database/database-manager.js",()=>({default:db}));
jest.unstable_mockModule("../../../src/modules/chat/chat-malware.service.js",()=>({scanChatAttachment:jest.fn()}));
const {default:communities}=await import("../../../src/modules/community/community.repository.js");
const {default:chat}=await import("../../../src/modules/chat/chat.repository.js");
const {default:messages}=await import("../../../src/modules/chat/chat-messages.service.js");
const {default:inbox}=await import("../../../src/modules/chat/chat-inbox.service.js");
const {createChatInboxNotifications,setNotificationPresence}=await import('../../../src/modules/chat/chat-notifications.service.js');
const {enqueueChatPush,processChatPush}=await import('../../../src/realtime/chat-push.worker.js');
const {default:notifications}=await import('../../../src/modules/notifications/notification.repository.js');
const {default:groups}=await import('../../../src/modules/groups/groups.repository.js');
const {notificationDeliveryAllowed}=await import('../../../src/modules/notifications/notification-delivery-access.js');
const migration=name=>readFileSync(new URL(`../../../src/database/migrations/${name}`,import.meta.url),"utf8");
const create=async(joinType="OPEN")=>(await communities.create(owner,{name:"Community",iconAssetId:iconId,joinType})).community;
const state=id=>pool.query("SELECT * FROM community.communities WHERE id=$1",[id]).then(r=>r.rows[0]);

(process.env.RUN_COMMUNITY_DB_TESTS==="1"?describe:describe.skip)("community management on isolated PostgreSQL",()=>{
  beforeAll(async()=>{
    directory=mkdtempSync("/tmp/artictern-community-");
    execFileSync("initdb",["-D",`${directory}/data`,"--auth=trust","--no-locale","--encoding=UTF8"],{stdio:"pipe"});
    execFileSync("pg_ctl",["-D",`${directory}/data`,"-l",`${directory}/pg.log`,"-o",`-k ${directory} -h ''`,"-w","start"],{stdio:"pipe"});
    pool=new pg.Pool({host:directory,user:userInfo().username,database:"postgres"});
    await pool.query(`CREATE SCHEMA auth;CREATE SCHEMA media;CREATE SCHEMA users;CREATE SCHEMA community;CREATE SCHEMA groups;CREATE SCHEMA chat;
      CREATE TABLE auth.users(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),status text);
      CREATE TABLE auth.sessions(id uuid PRIMARY KEY DEFAULT gen_random_uuid());
      CREATE TABLE media.assets(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),uploaded_by uuid,is_public boolean,deleted_at timestamp,processing_status text,mime_type text,file_size bigint);
      CREATE TABLE users.profiles(user_id uuid REFERENCES auth.users(id),username text,display_name text,profile_photo_asset_id uuid,deleted_at timestamp,is_verified boolean DEFAULT false);
      CREATE TABLE users.connections(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_low_id uuid REFERENCES auth.users(id),user_high_id uuid REFERENCES auth.users(id),connected_at timestamp DEFAULT clock_timestamp());
      CREATE TABLE users.blocked_users(user_id uuid,blocked_user_id uuid);
      CREATE TABLE groups.groups(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),owner_id uuid,status text,deleted_at timestamp,name text,cover_asset_id uuid);
      CREATE TABLE groups.group_members(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),group_id uuid,user_id uuid,status text);
      CREATE TABLE chat.conversations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),conversation_type text,group_id uuid,community_id uuid UNIQUE,direct_key text,request_status text,requested_by uuid,last_message_id uuid,deleted_at timestamp,created_at timestamp DEFAULT now(),updated_at timestamp DEFAULT now());
      CREATE TABLE chat.conversation_participants(conversation_id uuid REFERENCES chat.conversations(id) ON DELETE CASCADE,user_id uuid,left_at timestamp);
      CREATE TABLE chat.chat_messages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),conversation_id uuid REFERENCES chat.conversations(id) ON DELETE CASCADE,sent_by uuid,message_type text,message_content text,reply_to_message_id uuid,itinerary_id uuid,created_at timestamp DEFAULT clock_timestamp(),edited_at timestamp,group_event jsonb,change_request_id uuid,change_request_status text,change_request_changes jsonb);
      CREATE TABLE chat.message_assets(message_id uuid,asset_id uuid,display_order int);
      CREATE TABLE chat.message_reactions(message_id uuid,user_id uuid,reaction text,created_at timestamp DEFAULT now(),PRIMARY KEY(message_id,user_id));`);
    // Use the repository's actual baseline table definitions and constraints, verified against UAT.
    const source=readFileSync(new URL("../../../../database/migrations/001_initial_schema.sql",import.meta.url),"utf8");
    const tables=source.match(/CREATE TABLE community\.[\s\S]*?\n\);/g);
    expect(tables).toHaveLength(4);for(const sql of tables)await pool.query(sql);
    for(const sql of source.match(/ALTER TABLE ONLY community\.[\s\S]*?;\n/g)??[])await pool.query(sql);
    await pool.query('ALTER TABLE chat.chat_messages ALTER COLUMN message_content TYPE VARCHAR(512)');
    for(const name of ["076_chat_message_lifecycle.sql","077_chat_inbox_notifications.sql","078_chat_event_replay.sql","079_chat_conversation_event_sequence.sql","086_community_management.sql","091_community_invitations.sql","092_community_message_length.sql"])await pool.query(migration(name));
    await pool.query('ALTER TABLE media.assets ADD COLUMN storage_provider text, ADD COLUMN storage_key text; ALTER TABLE auth.sessions ADD COLUMN user_id uuid, ADD COLUMN expires_at timestamp');
    for(const name of ['093_notification_foundation.sql','094_notification_push_delivery.sql'])await pool.query(migration(name));
    await pool.query('CREATE SCHEMA explore; CREATE TABLE explore.posts(id uuid PRIMARY KEY)');
    await pool.query(migration('110_notification_lifecycle.sql'));await pool.query(migration('110_notification_lifecycle.sql'));
    await pool.query(`ALTER TABLE groups.groups ADD COLUMN itinerary_id uuid;
      ALTER TABLE groups.group_members ADD COLUMN role text DEFAULT 'MEMBER', ADD COLUMN added_by uuid,
        ADD COLUMN joined_at timestamp DEFAULT now(), ADD COLUMN removed_at timestamp, ADD COLUMN removed_by uuid,
        ADD COLUMN updated_at timestamp DEFAULT now(), ADD UNIQUE(group_id,user_id);
      CREATE UNIQUE INDEX test_group_conversation_unique ON chat.conversations(group_id);
      CREATE TABLE groups.group_invitations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),group_id uuid,
        invited_by uuid,invited_user_id uuid,status text DEFAULT 'PENDING',expires_at timestamp DEFAULT now()+INTERVAL '1 day',
        responded_at timestamp,updated_at timestamp DEFAULT now());
      CREATE SCHEMA itinerary; CREATE TABLE itinerary.itineraries(id uuid PRIMARY KEY,deleted_at timestamp);
      CREATE SCHEMA trip; CREATE TABLE trip.trips(id uuid PRIMARY KEY,itinerary_id uuid);
      CREATE TABLE trip.trip_participants(trip_id uuid,user_id uuid,added_by uuid,status text DEFAULT 'ACTIVE',
        removed_at timestamp,joined_at timestamp,updated_at timestamp,PRIMARY KEY(trip_id,user_id));`);
  },30000);
  afterAll(async()=>{await pool?.end();if(directory){try{execFileSync("pg_ctl",["-D",`${directory}/data`,"-m","fast","-w","stop"],{stdio:"pipe"});}finally{rmSync(directory,{recursive:true,force:true});}}});
  beforeEach(async()=>{
    failEvents=false;failNotifications=false;delete process.env.NOTIFICATION_PUSH_ENABLED;delete process.env.CHAT_PUSH_ENABLED;
    await pool.query("TRUNCATE community.communities,chat.conversations,auth.users,media.assets CASCADE");
    [owner,member,other]=[randomUUID(),randomUUID(),randomUUID()];
    for(const id of [owner,member,other]){
      await pool.query("INSERT INTO auth.users VALUES($1,'ACTIVE')",[id]);
      await pool.query("INSERT INTO users.profiles(user_id,username,display_name) VALUES($1,$2,$2)",[id,id]);
    }
    iconId=(await pool.query("INSERT INTO media.assets(uploaded_by,is_public,processing_status,mime_type) VALUES($1,true,'READY','image/png') RETURNING id",[owner])).rows[0].id;
  });
  afterEach(()=>{delete process.env.NOTIFICATION_PUSH_ENABLED;failNotifications=false;});
  test.each([undefined,null,''])('community creation rejects missing image at repository boundary %# without side effects',async iconAssetId=>{
    await expect(communities.create(owner,{name:'No image',iconAssetId,joinType:'OPEN'})).rejects.toMatchObject({code:'COMMUNITY.IMAGE_REQUIRED',statusCode:400});
    for(const table of ['community.communities','community.community_members','chat.conversations','chat.chat_messages','chat.event_outbox'])
      expect((await pool.query(`SELECT * FROM ${table}`)).rows).toHaveLength(0);
  });
  test.each([
    ['foreign',"uploaded_by=$2"],['private','is_public=false'],['pending',"processing_status='PENDING'"],
    ['deleted','deleted_at=now()'],['non-image',"mime_type='application/pdf'"],
  ])('community creation rejects %s image without creating membership/chat',async(_label,mutation)=>{
    await pool.query(`UPDATE media.assets SET ${mutation} WHERE id=$1`,mutation.includes('$2')?[iconId,other]:[iconId]);
    await expect(communities.create(owner,{name:'Invalid image',iconAssetId:iconId,joinType:'OPEN'})).rejects.toMatchObject({code:'COMMUNITY.IMAGE_NOT_ALLOWED',statusCode:422});
    for(const table of ['community.communities','community.community_members','chat.conversations','chat.chat_messages'])
      expect((await pool.query(`SELECT * FROM ${table}`)).rows).toHaveLength(0);
  });
  const connect = async (first, second, time = '2026-12-08 10:00:00.123456') => {
    const [low,high]=[first,second].sort();
    return (await pool.query('INSERT INTO users.connections(user_low_id,user_high_id,connected_at) VALUES($1,$2,$3) RETURNING id',[low,high,time])).rows[0].id;
  };
  test('invite candidates require active admin membership and reject unavailable communities',async()=>{
    const c=await create();
    await expect(communities.listInviteCandidates(member,c.id)).rejects.toMatchObject({statusCode:404,code:'COMMUNITY.NOT_FOUND'});
    await communities.join(member,c.id);
    await expect(communities.listInviteCandidates(member,c.id)).rejects.toMatchObject({statusCode:404});
    await pool.query("UPDATE community.community_members SET status='LEFT' WHERE community_id=$1 AND user_id=$2",[c.id,owner]);
    await expect(communities.listInviteCandidates(owner,c.id)).rejects.toMatchObject({statusCode:404});
    await pool.query("UPDATE community.community_members SET status='ACTIVE' WHERE community_id=$1 AND user_id=$2",[c.id,owner]);
    await pool.query('INSERT INTO community.community_bans(community_id,user_id,banned_user_id) VALUES($1,$2,$3)',[c.id,other,owner]);
    await expect(communities.listInviteCandidates(owner,c.id)).rejects.toMatchObject({statusCode:404});
    await pool.query('DELETE FROM community.community_bans WHERE community_id=$1',[c.id]);
    await pool.query('UPDATE community.communities SET deleted_at=now() WHERE id=$1',[c.id]);
    await expect(communities.listInviteCandidates(owner,c.id)).rejects.toMatchObject({statusCode:404});
    await expect(communities.listInviteCandidates(owner,randomUUID())).rejects.toMatchObject({statusCode:404});
  });
  test('authorized empty candidate list returns 200 shape and invalid cursor fails',async()=>{
    const c=await create();
    expect(await communities.listInviteCandidates(owner,c.id)).toEqual({communityId:c.id,candidates:[],pagination:{hasMore:false,nextCursor:null}});
    await expect(communities.listInviteCandidates(owner,c.id,{cursor:'invalid'})).rejects.toMatchObject({statusCode:400});
  });
  test('statuses reflect pending invitation by any admin and active membership takes precedence',async()=>{
    const c=await create();await connect(owner,member);await connect(owner,other);
    await communities.join(other,c.id);await communities.memberAction(owner,c.id,other,'role',{role:'ADMIN'});
    const invited=await communities.invite(other,c.id,member);
    const result=await communities.listInviteCandidates(owner,c.id);
    expect(result.candidates.find(x=>x.userId===member)).toMatchObject({inviteStatus:'INVITATION_SENT',canInvite:false,
      invitation:{id:invited.invitation.id,status:'PENDING',invitedBy:other,expiresAt:null},profilePhoto:null});
    expect(result.candidates.find(x=>x.userId===other)).toMatchObject({inviteStatus:'ALREADY_MEMBER',canInvite:false,invitation:null});
    await communities.respondInvitation(member,c.id,invited.invitation.id,'ACCEPTED');
    expect((await communities.listInviteCandidates(owner,c.id)).candidates.find(x=>x.userId===member))
      .toMatchObject({inviteStatus:'ALREADY_MEMBER',canInvite:false,invitation:null});
  });
  test.each(['DECLINED','CANCELLED'])('resolved %s invitation permits inviting again',async status=>{
    const c=await create();await connect(owner,member);
    await communities.invite(owner,c.id,member);
    await pool.query('UPDATE community.community_member_request SET status=$2 WHERE community_id=$1',[c.id,status]);
    expect((await communities.listInviteCandidates(owner,c.id)).candidates[0]).toMatchObject({inviteStatus:'INVITE',canInvite:true,invitation:null});
  });
  test('excludes either-direction blocks, inactive/deleted/banned users and nonconnections',async()=>{
    const c=await create();await connect(owner,member);
    expect((await communities.listInviteCandidates(owner,c.id)).candidates.map(x=>x.userId)).toEqual([member]);
    for(const pair of [[owner,member],[member,owner]]){
      await pool.query('INSERT INTO users.blocked_users VALUES($1,$2)',pair);
      expect((await communities.listInviteCandidates(owner,c.id)).candidates).toEqual([]);
      await pool.query('DELETE FROM users.blocked_users');
    }
    await pool.query("UPDATE auth.users SET status='INACTIVE' WHERE id=$1",[member]);
    expect((await communities.listInviteCandidates(owner,c.id)).candidates).toEqual([]);
    await pool.query("UPDATE auth.users SET status='ACTIVE' WHERE id=$1",[member]);
    await pool.query('UPDATE users.profiles SET deleted_at=now() WHERE user_id=$1',[member]);
    expect((await communities.listInviteCandidates(owner,c.id)).candidates).toEqual([]);
    await pool.query('UPDATE users.profiles SET deleted_at=null WHERE user_id=$1',[member]);
    await pool.query('INSERT INTO community.community_bans(community_id,user_id,banned_user_id) VALUES($1,$2,$3)',[c.id,owner,member]);
    expect((await communities.listInviteCandidates(owner,c.id)).candidates).toEqual([]);
  });
  test('cursor pagination preserves microseconds and equal-time UUID ordering without duplicates',async()=>{
    const c=await create();await connect(owner,member);await connect(owner,other);
    const first=await communities.listInviteCandidates(owner,c.id,{limit:1});
    expect(first.pagination.hasMore).toBe(true);
    const second=await communities.listInviteCandidates(owner,c.id,{limit:1,cursor:first.pagination.nextCursor});
    expect(new Set([...first.candidates,...second.candidates].map(x=>x.userId))).toEqual(new Set([member,other]));
    expect(second.pagination).toEqual({hasMore:false,nextCursor:null});
    await pool.query("UPDATE users.connections SET connected_at='2026-12-08 10:00:00.123457' WHERE user_low_id=$1 OR user_high_id=$1",[member]);
    const precise=await communities.listInviteCandidates(owner,c.id,{limit:1});
    expect(precise.candidates[0].userId).toBe(member);
    expect((await communities.listInviteCandidates(owner,c.id,{limit:1,cursor:precise.pagination.nextCursor})).candidates[0].userId).toBe(other);
  });
  test('profile photo mapping and listing are read-only',async()=>{
    const c=await create();await connect(owner,member);
    await pool.query("UPDATE media.assets SET storage_provider='local',storage_key='profile/test.png' WHERE id=$1",[iconId]);
    await pool.query('UPDATE users.profiles SET profile_photo_asset_id=$1,is_verified=true WHERE user_id=$2',[iconId,member]);
    const before=(await pool.query('SELECT count(*) FROM notification.event_outbox')).rows;
    const candidate=(await communities.listInviteCandidates(owner,c.id)).candidates[0];
    expect(candidate).toMatchObject({userId:member,isVerified:true,profilePhoto:{assetId:iconId,url:`/api/v1/media/assets/${iconId}/content`,mimeType:'image/png'}});
    expect((await pool.query('SELECT count(*) FROM notification.event_outbox')).rows).toEqual(before);
    expect((await pool.query('SELECT count(*) FROM community.community_member_request WHERE community_id=$1',[c.id])).rows[0].count).toBe('0');
    await pool.query('UPDATE media.assets SET deleted_at=now() WHERE id=$1',[iconId]);
    expect((await communities.listInviteCandidates(owner,c.id)).candidates[0].profilePhoto).toBeNull();
  });
  test('new community invitation notifies recipient once with current actor and invitation navigation',async()=>{
    const c=await create('APPROVAL');
    const first=await communities.invite(owner,c.id,member);await communities.invite(owner,c.id,member);
    const {default:notifications}=await import('../../../src/modules/notifications/notification.repository.js');
    const listed=(await notifications.list(member,{limit:20})).notifications;
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({type:'COMMUNITY_INVITATION_RECEIVED',category:'GROUPS',actorId:owner,
      actor:{userId:owner,username:owner},target:{type:'COMMUNITY',id:c.id},
      deepLink:`https://artictern.com/community/${c.id}/invitations/${first.invitation.id}`,navigation:{screen:'COMMUNITY_INVITATIONS',params:{communityId:c.id,invitationId:first.invitation.id}}});
    expect((await notifications.unread(member)).unreadCount).toBe(1);
    expect((await notifications.list(owner,{limit:20})).notifications).toHaveLength(0);
    expect((await pool.query('SELECT * FROM notification.event_outbox')).rows).toHaveLength(1);
    expect(await chat.access(pool,c.conversationId,member)).toBeNull();
    await communities.respondInvitation(member,c.id,first.invitation.id,'ACCEPTED');
    await communities.respondInvitation(member,c.id,first.invitation.id,'ACCEPTED');
    expect((await notifications.list(member,{limit:20})).notifications).toHaveLength(1);
  });
  test('concurrent admin invitations create one request and one notification',async()=>{
    const c=await create();
    const results=await Promise.all(Array.from({length:5},()=>communities.invite(owner,c.id,member)));
    expect(results.filter(r=>r.updated)).toHaveLength(1);
    for(const table of ['community.community_member_request','notification.notifications','notification.event_outbox'])expect((await pool.query(`SELECT * FROM ${table}`)).rows).toHaveLength(1);
  });
  test('notification failure rolls back invitation and permits clean retry',async()=>{
    const c=await create();failNotifications=true;
    await expect(communities.invite(owner,c.id,member)).rejects.toThrow('notification outbox unavailable');
    for(const table of ['community.community_member_request','notification.notifications','notification.event_outbox','notification.push_outbox'])expect((await pool.query(`SELECT * FROM ${table}`)).rows).toHaveLength(0);
    failNotifications=false;expect((await communities.invite(owner,c.id,member)).updated).toBe(true);
  });
  test('unauthorized, self, blocked, inactive and banned invitations create no notifications',async()=>{
    const c=await create();
    await expect(communities.invite(other,c.id,member)).rejects.toMatchObject({statusCode:404});
    await expect(communities.invite(owner,c.id,owner)).rejects.toMatchObject({statusCode:422});
    await pool.query('INSERT INTO users.blocked_users VALUES($1,$2)',[member,owner]);
    await expect(communities.invite(owner,c.id,member)).rejects.toMatchObject({statusCode:404});
    await pool.query('DELETE FROM users.blocked_users');
    await pool.query("UPDATE auth.users SET status='INACTIVE' WHERE id=$1",[member]);
    await expect(communities.invite(owner,c.id,member)).rejects.toMatchObject({statusCode:404});
    await pool.query("UPDATE auth.users SET status='ACTIVE' WHERE id=$1",[member]);
    await communities.memberAction(owner,c.id,member,'ban');
    await expect(communities.invite(owner,c.id,member)).rejects.toMatchObject({statusCode:409});
    for(const table of ['notification.notifications','notification.event_outbox','notification.push_outbox'])expect((await pool.query(`SELECT * FROM ${table}`)).rows).toHaveLength(0);
  });
  test('GROUPS preferences suppress inbox and push without changing invitation behavior',async()=>{
    const c=await create();process.env.NOTIFICATION_PUSH_ENABLED='true';
    await pool.query("INSERT INTO notification.preferences(user_id,category,in_app,push) VALUES($1,'GROUPS',false,false)",[member]);
    expect((await communities.invite(owner,c.id,member)).updated).toBe(true);
    expect((await pool.query('SELECT in_app,push FROM notification.notifications')).rows).toEqual([{in_app:false,push:false}]);
    for(const table of ['notification.event_outbox','notification.push_outbox'])expect((await pool.query(`SELECT * FROM ${table}`)).rows).toHaveLength(0);
  });
  test.each(['true','false'])('community invitation push queue respects enabled=%s and retries',async flag=>{
    const c=await create();process.env.NOTIFICATION_PUSH_ENABLED=flag;
    const session=randomUUID();await pool.query("INSERT INTO auth.sessions(id,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')",[session,member]);
    await pool.query("INSERT INTO chat.push_devices(id,user_id,session_id,platform,token,token_hash) VALUES($1,$2,$3,'android','community-test-token','community-test-hash')",[randomUUID(),member,session]);
    await communities.invite(owner,c.id,member);await communities.invite(owner,c.id,member);
    expect((await pool.query('SELECT * FROM notification.push_outbox')).rows).toHaveLength(flag==='true'?1:0);
  });
  test('decline/cancel do not notify; a new invitation after resolution gets its own identity',async()=>{
    const c=await create();const first=await communities.invite(owner,c.id,member);
    await communities.respondInvitation(member,c.id,first.invitation.id,'DECLINED');
    expect((await pool.query('SELECT * FROM notification.notifications')).rows).toHaveLength(1);
    const second=await communities.invite(owner,c.id,member);expect(second.invitation.id).not.toBe(first.invitation.id);
    await communities.respondInvitation(owner,c.id,second.invitation.id,'CANCELLED',true);
    expect((await pool.query('SELECT * FROM notification.notifications')).rows).toHaveLength(2);
  });
  test.each(["OPEN","APPROVAL"])("create %s community is atomic with admin membership and conversation",async mode=>{
    const c=await create(mode);expect(c).toMatchObject({viewerRole:"ADMIN",memberCount:1,joinType:mode});expect(c.conversationId).toBeTruthy();
    expect(await chat.access(pool,c.conversationId,owner)).toMatchObject({can_send:true});
    expect((await communities.list(owner,{limit:10},true)).communities).toHaveLength(1);
    expect((await communities.list(member,{limit:10},true)).communities).toHaveLength(0);
  });
  const notices=async c=>(await pool.query('SELECT * FROM chat.chat_messages WHERE conversation_id=$1 ORDER BY created_at,id',[c.conversationId])).rows;
  test('creation and open join create named SYSTEM notices once and rejoining adds one new notice',async()=>{
    await pool.query("UPDATE users.profiles SET display_name='Sparsh' WHERE user_id=$1",[owner]);
    await pool.query("UPDATE users.profiles SET display_name='Guri' WHERE user_id=$1",[member]);
    const c=await create();
    expect((await notices(c))[0]).toMatchObject({message_type:'SYSTEM',message_content:'Sparsh created the community.',
      group_event:{type:'COMMUNITY_CREATED',communityId:c.id,actorId:owner,memberId:owner}});
    await communities.join(member,c.id);await communities.join(member,c.id);
    expect((await notices(c)).map(x=>x.group_event.type)).toEqual(['COMMUNITY_CREATED','MEMBER_JOINED']);
    expect((await notices(c))[1].message_content).toBe('Guri joined the community.');
    await communities.memberAction(member,c.id,member,'leave');
    expect((await notices(c)).at(-1)).toMatchObject({message_content:'Guri left the community.',group_event:{type:'MEMBER_LEFT',actorId:member,memberId:member}});
    await expect(communities.memberAction(member,c.id,member,'leave')).rejects.toMatchObject({statusCode:404});
    await communities.join(member,c.id);
    const rows=await notices(c);
    expect(rows.map(x=>x.group_event.type)).toEqual(['COMMUNITY_CREATED','MEMBER_JOINED','MEMBER_LEFT','MEMBER_JOINED']);
    expect((await pool.query("SELECT count(*) FROM chat.event_outbox WHERE conversation_id=$1 AND event_type='message.created'",[c.conversationId])).rows[0].count).toBe('4');
    expect((await pool.query('SELECT last_message_id FROM chat.conversations WHERE id=$1',[c.conversationId])).rows[0].last_message_id).toBe(rows.at(-1).id);
  });
  test('approval emits join notice only upon acceptance and attributes reviewer and member correctly',async()=>{
    const c=await create('APPROVAL');const request=await communities.join(member,c.id);
    expect((await notices(c)).map(x=>x.group_event.type)).toEqual(['COMMUNITY_CREATED']);
    await communities.review(owner,c.id,request.requestId,'ACCEPTED');
    await communities.review(owner,c.id,request.requestId,'ACCEPTED');
    expect((await notices(c))).toHaveLength(2);
    expect((await notices(c))[1].group_event).toMatchObject({type:'MEMBER_JOINED',actorId:owner,memberId:member});
  });
  test('invitation acceptance emits one join notice; sending, decline and cancellation do not',async()=>{
    const c=await create('APPROVAL');const invite=await communities.invite(owner,c.id,member);
    expect(await notices(c)).toHaveLength(1);
    await communities.respondInvitation(member,c.id,invite.invitation.id,'ACCEPTED');
    await communities.respondInvitation(member,c.id,invite.invitation.id,'ACCEPTED');
    const second=await communities.invite(owner,c.id,other);
    await communities.respondInvitation(other,c.id,second.invitation.id,'DECLINED');
    const third=await communities.invite(owner,c.id,other);
    await communities.respondInvitation(owner,c.id,third.invitation.id,'CANCELLED',true);
    expect((await notices(c)).map(x=>x.group_event.type)).toEqual(['COMMUNITY_CREATED','MEMBER_JOINED']);
  });
  test('regular member removal and ban emit one notice only for active membership',async()=>{
    const c=await create();await communities.join(member,c.id);
    await communities.memberAction(owner,c.id,member,'remove');
    expect((await notices(c)).at(-1).group_event).toMatchObject({type:'MEMBER_REMOVED',actorId:owner,memberId:member});
    await communities.join(member,c.id);await communities.memberAction(owner,c.id,member,'ban');
    const count=(await notices(c)).length;
    await communities.memberAction(owner,c.id,member,'ban');
    await communities.memberAction(owner,c.id,other,'ban');
    expect(await notices(c)).toHaveLength(count);
    expect((await notices(c)).filter(x=>x.group_event.type==='MEMBER_REMOVED')).toHaveLength(2);
  });
  test('notice journaling failures roll back creation, joins and departures atomically',async()=>{
    failEvents=true;await expect(create()).rejects.toThrow('outbox unavailable');
    expect((await pool.query('SELECT * FROM community.communities')).rows).toHaveLength(0);
    failEvents=false;const c=await create();failEvents=true;
    await expect(communities.join(member,c.id)).rejects.toThrow('outbox unavailable');
    expect((await state(c.id)).member_count).toBe(1);expect(await notices(c)).toHaveLength(1);
    failEvents=false;await communities.join(member,c.id);failEvents=true;
    await expect(communities.memberAction(member,c.id,member,'leave')).rejects.toThrow('outbox unavailable');
    expect((await state(c.id)).member_count).toBe(2);expect(await notices(c)).toHaveLength(2);
  });
  test.each(['approval','invitation'])('%s acceptance rolls back membership and pending decision when join notice fails',async path=>{
    const c=await create('APPROVAL');
    const pending=path==='approval'?await communities.join(member,c.id):await communities.invite(owner,c.id,member);
    failEvents=true;
    const decision=()=>path==='approval'?communities.review(owner,c.id,pending.requestId,'ACCEPTED')
      :communities.respondInvitation(member,c.id,pending.invitation.id,'ACCEPTED');
    await expect(decision()).rejects.toThrow('outbox unavailable');
    expect((await state(c.id)).member_count).toBe(1);expect(await notices(c)).toHaveLength(1);
    const requestId=path==='approval'?pending.requestId:pending.invitation.id;
    expect((await pool.query('SELECT status FROM community.community_member_request WHERE id=$1',[requestId])).rows[0].status).toBe('PENDING');
    failEvents=false;await decision();await decision();
    expect(await notices(c)).toHaveLength(2);
    await expect(messages.mutate(owner,c.conversationId,(await notices(c))[0].id,'edit',{text:'Cannot edit notice'})).rejects.toMatchObject({statusCode:403});
  });
  test("name and image changes create SYSTEM notices once with message delivery events",async()=>{
    const c=await create();
    const nextIcon=(await pool.query("INSERT INTO media.assets(uploaded_by,is_public,processing_status,mime_type) VALUES($1,true,'READY','image/png') RETURNING id",[owner])).rows[0].id;
    await communities.update(owner,c.id,{name:"Updated community",iconAssetId:nextIcon});
    await communities.update(owner,c.id,{name:"Updated community",iconAssetId:nextIcon,description:"Description only"});
    const {rows}=await pool.query("SELECT * FROM chat.chat_messages WHERE conversation_id=$1 AND group_event->>'type'<>'COMMUNITY_CREATED' ORDER BY created_at,id",[c.conversationId]);
    expect(rows).toHaveLength(2);
    expect(rows.every(r=>r.message_type==="SYSTEM")).toBe(true);
    expect(rows.map(r=>r.group_event.type)).toEqual(["COMMUNITY_NAME_CHANGED","COMMUNITY_IMAGE_CHANGED"]);
    expect(rows[0].group_event).toMatchObject({communityId:c.id,actorId:owner,previousName:"Community",communityName:"Updated community"});
    expect(rows[1].group_event.imageAssetId).toBe(nextIcon);
    expect(Number((await pool.query("SELECT COUNT(*) FROM chat.event_outbox WHERE conversation_id=$1 AND event_type='message.created'",[c.conversationId])).rows[0].count)).toBe(3);
    expect((await pool.query("SELECT last_message_id FROM chat.conversations WHERE id=$1",[c.conversationId])).rows[0].last_message_id).toBe(rows[1].id);
  });
  test("promotion, demotion, admin removal and automatic succession create notices",async()=>{
    const c=await create();await communities.join(member,c.id);await communities.join(other,c.id);
    await communities.memberAction(owner,c.id,member,"role",{role:"ADMIN"});
    await communities.memberAction(owner,c.id,member,"role",{role:"ADMIN"});
    await communities.memberAction(owner,c.id,member,"role",{role:"MEMBER"});
    await communities.memberAction(owner,c.id,member,"role",{role:"ADMIN"});
    await communities.memberAction(owner,c.id,member,"remove");
    await communities.memberAction(owner,c.id,owner,"leave");
    const {rows}=await pool.query("SELECT group_event FROM chat.chat_messages WHERE conversation_id=$1 ORDER BY created_at,id",[c.conversationId]);
    expect(rows.map(r=>r.group_event.type)).toEqual(["COMMUNITY_CREATED","MEMBER_JOINED","MEMBER_JOINED","ADMIN_PROMOTED","ADMIN_DEMOTED","ADMIN_PROMOTED","ADMIN_REMOVED","ADMIN_LEFT","ADMIN_PROMOTED"]);
    expect(rows.at(-1).group_event).toMatchObject({memberId:other,automatic:true});
  });
  test("notice outbox failure rolls back metadata and role changes",async()=>{
    const c=await create();await communities.join(member,c.id);failEvents=true;
    await expect(communities.update(owner,c.id,{name:"Must roll back"})).rejects.toThrow("outbox unavailable");
    await expect(communities.memberAction(owner,c.id,member,"role",{role:"ADMIN"})).rejects.toThrow("outbox unavailable");
    expect((await state(c.id)).name).toBe("Community");
    expect((await pool.query("SELECT role FROM community.community_members WHERE community_id=$1 AND user_id=$2",[c.id,member])).rows[0].role).toBe("MEMBER");
    expect((await pool.query("SELECT group_event->>'type' AS type FROM chat.chat_messages WHERE conversation_id=$1 ORDER BY created_at,id",[c.conversationId])).rows.map(x=>x.type)).toEqual(['COMMUNITY_CREATED','MEMBER_JOINED']);
  });
  test("share URLs are consistent in creation, details and both lists without bypassing membership",async()=>{
    const c=await create("APPROVAL");
    const expected=`${(process.env.PUBLIC_WEB_URL??"https://artictern.com").trim().replace(/\/+$/,"")}/community/${c.id}`;
    expect(c.shareUrl).toBe(expected);
    expect((await communities.get(member,c.id)).community).toMatchObject({shareUrl:expected,conversationId:null,viewerRole:null});
    expect((await communities.list(member,{limit:10})).communities[0].shareUrl).toBe(expected);
    expect((await communities.list(owner,{limit:10},true)).communities[0].shareUrl).toBe(expected);
    const updated=await communities.update(owner,c.id,{name:"Renamed"});
    expect(updated.community.shareUrl).toBe(expected);
    const joined=await communities.join(member,c.id);expect(joined.status).toBe("PENDING");
    expect(await chat.access(pool,c.conversationId,member)).toBeNull();
    await communities.memberAction(owner,c.id,member,"ban");
    await expect(communities.get(member,c.id)).rejects.toMatchObject({statusCode:404});
    expect((await communities.list(member,{limit:10})).communities).toHaveLength(0);
    await communities.remove(owner,c.id);
    await expect(communities.get(owner,c.id)).rejects.toMatchObject({statusCode:404});
  });
  test("multipart image and community creation share one rollback boundary",async()=>{
    const assetId=randomUUID();
    await expect(db.transaction(async client=>{
      await client.query("INSERT INTO media.assets(id,uploaded_by,is_public,processing_status,mime_type) VALUES($1,$2,true,'READY','image/png')",[assetId,owner]);
      await communities.createInTransaction(owner,{name:"Rollback",iconAssetId:assetId,joinType:"OPEN"},client);
      throw Error("rollback after creation");
    })).rejects.toThrow("rollback after creation");
    for(const table of ["community.communities","community.community_members","chat.conversations"]){
      expect((await pool.query(`SELECT COUNT(*)::int AS count FROM ${table}`)).rows[0].count).toBe(0);
    }
    expect((await pool.query("SELECT id FROM media.assets WHERE id=$1",[assetId])).rows).toHaveLength(0);
    const id=await db.transaction(async client=>{
      await client.query("INSERT INTO media.assets(id,uploaded_by,is_public,processing_status,mime_type) VALUES($1,$2,true,'READY','image/png')",[assetId,owner]);
      return communities.createInTransaction(owner,{name:"Committed",iconAssetId:assetId,joinType:"OPEN"},client);
    });
    expect((await communities.get(owner,id)).community).toMatchObject({name:"Committed",viewerRole:"ADMIN",image:{id:assetId}});
  });
  test("multipart image replacement and metadata updates share the event transaction",async()=>{
    const c=await create("APPROVAL"),assetId=randomUUID();
    failEvents=true;
    await expect(db.transaction(async client=>{
      await communities.lockForUpdate(owner,c.id,client);
      await client.query("INSERT INTO media.assets(id,uploaded_by,is_public,processing_status,mime_type) VALUES($1,$2,true,'READY','image/png')",[assetId,owner]);
      await communities.updateInTransaction(owner,c.id,{name:"New",iconAssetId:assetId},client);
    })).rejects.toThrow("outbox unavailable");
    failEvents=false;
    expect(await state(c.id)).toMatchObject({name:"Community",icon_asset_id:iconId,join_type:"APPROVAL"});
    expect((await pool.query("SELECT id FROM media.assets WHERE id=$1",[assetId])).rows).toHaveLength(0);
    await db.transaction(async client=>{
      await communities.lockForUpdate(owner,c.id,client);
      await client.query("INSERT INTO media.assets(id,uploaded_by,is_public,processing_status,mime_type) VALUES($1,$2,true,'READY','image/png')",[assetId,owner]);
      await communities.updateInTransaction(owner,c.id,{iconAssetId:assetId},client);
    });
    expect(await state(c.id)).toMatchObject({name:"Community",icon_asset_id:assetId,join_type:"APPROVAL"});
    expect((await pool.query("SELECT id FROM media.assets WHERE id=$1",[iconId])).rows).toHaveLength(1);
    await expect(db.transaction(client=>communities.lockForUpdate(member,c.id,client))).rejects.toMatchObject({statusCode:404});
  });
  test("foreign, private, deleted or non-image icons are rejected without creating rows",async()=>{
    await expect(communities.create(member,{name:"bad",iconAssetId:iconId,joinType:"OPEN"})).rejects.toMatchObject({statusCode:422});
    for(const sql of ["is_public=false","deleted_at=now()","mime_type='video/mp4'"]){
      await pool.query("UPDATE media.assets SET is_public=true,deleted_at=NULL,mime_type='image/png' WHERE id=$1",[iconId]);
      await pool.query(`UPDATE media.assets SET ${sql} WHERE id=$1`,[iconId]);
      await expect(create()).rejects.toMatchObject({statusCode:422});
    }
    expect((await pool.query("SELECT * FROM community.communities")).rows).toHaveLength(0);
  });
  test("open join is idempotent, lists profiles and allows reactions but not member messages",async()=>{
    const c=await create();await communities.join(member,c.id);await communities.join(member,c.id);
    expect((await state(c.id)).member_count).toBe(2);
    expect((await communities.members(member,c.id,{limit:10})).members).toHaveLength(2);
    const sent=await messages.send(owner,c.conversationId,{clientMessageId:randomUUID(),text:"Admin notice"});
    await expect(messages.send(member,c.conversationId,{clientMessageId:randomUUID(),text:"No"})).rejects.toMatchObject({statusCode:403});
    await messages.react(member,c.conversationId,sent.message.id,"👍");
    expect((await pool.query("SELECT * FROM chat.message_reactions")).rows).toHaveLength(1);
    expect((await inbox.list(member,{limit:10,archived:false})).conversations[0]).toMatchObject({canSend:false,unreadCount:2});
  });
  test('community messages send and edit at 4096 characters with unchanged admin permissions',async()=>{
    const c=await create();await communities.join(member,c.id);
    const sent=await messages.send(owner,c.conversationId,{clientMessageId:randomUUID(),text:'x'.repeat(4096)});
    expect(sent.message.text).toHaveLength(4096);
    await messages.mutate(owner,c.conversationId,sent.message.id,'edit',{text:'y'.repeat(4096)});
    expect((await pool.query('SELECT message_content FROM chat.chat_messages WHERE id=$1',[sent.message.id])).rows[0].message_content).toBe('y'.repeat(4096));
    await expect(messages.send(owner,c.conversationId,{clientMessageId:randomUUID(),text:'x'.repeat(4097)})).rejects.toMatchObject({statusCode:400});
    await expect(messages.send(owner,c.conversationId,{clientMessageId:randomUUID(),assetIds:Array.from({length:6},()=>randomUUID())})).rejects.toMatchObject({statusCode:400});
    await expect(messages.send(member,c.conversationId,{clientMessageId:randomUUID(),text:'x'.repeat(4096)})).rejects.toMatchObject({statusCode:403});
    await expect(messages.mutate(owner,c.conversationId,sent.message.id,'edit',{text:'x'.repeat(4097)})).rejects.toMatchObject({statusCode:400});
    await pool.query(migration('092_community_message_length.sql'));
  });
  test('community sends five mixed image/video attachments in one ordered message without text',async()=>{
    const c=await create();
    await pool.query('ALTER TABLE media.assets ADD COLUMN IF NOT EXISTS storage_key text, ADD COLUMN IF NOT EXISTS storage_provider text');
    await pool.query('CREATE TABLE IF NOT EXISTS chat.asset_optimizations(asset_id uuid,status text,metadata jsonb)');
    const ids=[];
    for(let i=0;i<5;i++)ids.push((await pool.query(`INSERT INTO media.assets(uploaded_by,is_public,processing_status,mime_type,storage_key,storage_provider)
      VALUES($1,false,'READY',$2,$3,'local') RETURNING id`,[owner,i%2?'video/mp4':'image/jpeg',`chat/test-${i}`])).rows[0].id);
    const sent=await messages.send(owner,c.conversationId,{clientMessageId:randomUUID(),assetIds:ids});
    expect(sent.message.assets.map(a=>a.id)).toEqual(ids);
    expect(sent.message.assets.map(a=>a.mimeType)).toEqual(['image/jpeg','video/mp4','image/jpeg','video/mp4','image/jpeg']);
    expect((await pool.query('SELECT COUNT(*) FROM chat.chat_messages WHERE conversation_id=$1',[c.conversationId])).rows[0].count).toBe('2');
  });
  test("community lists expose personal unread previews without leaking messages to suggestions",async()=>{
    const c=await create();await communities.join(member,c.id);
    const list=async user=>(await communities.list(user,{limit:10},true)).communities[0];
    expect(await list(member)).toMatchObject({unreadCount:1,lastMessage:{type:'SYSTEM'},lastUnreadMessage:{type:'SYSTEM'}});
    const joined=(await pool.query("SELECT id FROM chat.chat_messages WHERE conversation_id=$1 AND group_event->>'type'='MEMBER_JOINED'",[c.conversationId])).rows[0];
    await inbox.read(member,c.conversationId,joined.id);
    await inbox.read(owner,c.conversationId,joined.id);
    const first=(await messages.send(owner,c.conversationId,{clientMessageId:randomUUID(),text:"First"})).message;
    const attachment=(await messages.send(owner,c.conversationId,{clientMessageId:randomUUID(),text:"Attachment preview"})).message;
    await pool.query("UPDATE chat.chat_messages SET message_type='IMAGE',message_content=NULL WHERE id=$1",[attachment.id]);
    expect(await list(member)).toMatchObject({unreadCount:2,lastMessage:{id:attachment.id,type:"IMAGE",text:null},lastUnreadMessage:{id:attachment.id,type:"IMAGE"}});
    expect(await list(owner)).toMatchObject({unreadCount:0,lastUnreadMessage:null,lastMessage:{id:attachment.id}});
    expect((await communities.list(other,{limit:10})).communities[0]).toMatchObject({conversationId:null,unreadCount:0,lastMessage:null,lastUnreadMessage:null});
    await inbox.read(member,c.conversationId,first.id);
    expect(await list(member)).toMatchObject({unreadCount:1,lastUnreadMessage:{id:attachment.id}});
    await pool.query("INSERT INTO chat.message_receipts(message_id,user_id,read_at) VALUES($1,$2,CURRENT_TIMESTAMP)",[attachment.id,member]);
    expect(await list(member)).toMatchObject({unreadCount:0,lastUnreadMessage:null,lastMessage:{id:attachment.id}});
    await pool.query("DELETE FROM chat.message_receipts WHERE message_id=$1",[attachment.id]);
    await pool.query("INSERT INTO chat.hidden_messages(message_id,user_id) VALUES($1,$2)",[attachment.id,member]);
    expect(await list(member)).toMatchObject({unreadCount:0,lastUnreadMessage:null,lastMessage:{id:first.id}});
    await pool.query("DELETE FROM chat.hidden_messages WHERE message_id=$1",[attachment.id]);
    await pool.query("UPDATE chat.chat_messages SET deleted_at=CURRENT_TIMESTAMP WHERE id=$1",[attachment.id]);
    expect(await list(member)).toMatchObject({unreadCount:0,lastUnreadMessage:null,lastMessage:{id:attachment.id,deleted:true,text:null}});
    expect((await list(member)).lastMessage.createdAt).toMatch(/Z$/);
    await communities.memberAction(member,c.id,member,"leave");
    expect((await communities.list(member,{limit:10})).communities[0]).toMatchObject({conversationId:null,unreadCount:0,lastMessage:null,lastUnreadMessage:null});
  });
  test('my communities sort by latest visible message with creation fallback and matching cursor',async()=>{
    const older=await create(),newer=await create();
    await pool.query("UPDATE chat.chat_messages SET created_at=CASE WHEN conversation_id=$1 THEN '2026-01-01'::timestamp ELSE '2026-01-02'::timestamp END WHERE conversation_id=ANY($2::uuid[])",[older.conversationId,[older.conversationId,newer.conversationId]]);
    await pool.query("UPDATE community.communities SET created_at=CASE WHEN id=$1 THEN '2026-01-01'::timestamp ELSE '2026-01-02'::timestamp END WHERE id=ANY($2::uuid[])",[older.id,[older.id,newer.id]]);
    expect((await communities.list(owner,{limit:10},true)).communities.map(c=>c.id)).toEqual([newer.id,older.id]);
    const sent=await messages.send(owner,older.conversationId,{clientMessageId:randomUUID(),text:'Most recent'});
    await pool.query("UPDATE chat.chat_messages SET created_at='2026-01-03 12:00:00.123456' WHERE id=$1",[sent.message.id]);
    const page=await communities.list(owner,{limit:1},true);
    expect(page.communities[0].id).toBe(older.id);
    expect(page.pagination.hasMore).toBe(true);
    expect(JSON.parse(Buffer.from(page.pagination.nextCursor,'base64url').toString()).createdAt).toBe('2026-01-03 12:00:00.123456');
    expect((await communities.list(owner,{limit:1,cursor:page.pagination.nextCursor},true)).communities.map(c=>c.id)).toEqual([newer.id]);
    expect((await communities.list(other,{limit:10})).communities.map(c=>c.id)).toEqual([newer.id,older.id]);
    await pool.query('INSERT INTO chat.hidden_messages(message_id,user_id) VALUES($1,$2)',[sent.message.id,owner]);
    expect((await communities.list(owner,{limit:10},true)).communities.map(c=>c.id)).toEqual([newer.id,older.id]);
    await pool.query('DELETE FROM chat.hidden_messages WHERE message_id=$1',[sent.message.id]);
    await communities.update(owner,newer.id,{description:'Metadata must not reorder inbox'});
    expect((await communities.list(owner,{limit:10},true)).communities.map(c=>c.id)).toEqual([older.id,newer.id]);
    await messages.send(owner,newer.conversationId,{clientMessageId:randomUUID(),text:'Newest message'});
    expect((await communities.list(owner,{limit:10},true)).communities.map(c=>c.id)).toEqual([newer.id,older.id]);
  });
  test("approval requires admin review; pending members cannot access chat",async()=>{
    const c=await create("APPROVAL"),r=await communities.join(member,c.id);
    expect(await communities.join(member,c.id)).toMatchObject({requestId:r.requestId,updated:false});
    expect(await chat.access(pool,c.conversationId,member)).toBeNull();
    expect((await communities.requests(owner,c.id,{limit:10,status:"PENDING"})).requests).toHaveLength(1);
    await expect(communities.review(other,c.id,r.requestId,"ACCEPTED")).rejects.toMatchObject({statusCode:404});
    await communities.review(owner,c.id,r.requestId,"ACCEPTED");
    expect(await communities.review(owner,c.id,r.requestId,"ACCEPTED")).toMatchObject({updated:false});
    expect(await chat.access(pool,c.conversationId,member)).toMatchObject({can_send:false});
  });
  test("requester can cancel only their request, reject/cancel can be followed by a new request",async()=>{
    const c=await create("APPROVAL"),r=await communities.join(member,c.id);
    await expect(communities.review(other,c.id,r.requestId,"CANCELLED",true)).rejects.toMatchObject({statusCode:404});
    await communities.review(member,c.id,r.requestId,"CANCELLED",true);
    const next=await communities.join(member,c.id);expect(next.requestId).not.toBe(r.requestId);
    await communities.review(owner,c.id,next.requestId,"REJECTED");
    await expect(communities.review(owner,c.id,next.requestId,"ACCEPTED")).rejects.toMatchObject({statusCode:409});
    expect((await communities.join(member,c.id)).status).toBe("PENDING");
  });
  test("admins have equal powers and demoted creators do not retain privileged access",async()=>{
    const c=await create();await communities.join(member,c.id);
    await communities.memberAction(owner,c.id,member,"role",{role:"ADMIN"});
    await communities.memberAction(member,c.id,owner,"role",{role:"MEMBER"});
    await expect(communities.update(owner,c.id,{name:"forbidden"})).rejects.toMatchObject({statusCode:404});
    await communities.update(member,c.id,{name:"Updated",description:"Description"});
    expect((await communities.get(owner,c.id)).community.name).toBe("Updated");
    expect(await chat.access(pool,c.conversationId,owner)).toMatchObject({can_send:false});
    await communities.remove(member,c.id);expect(await chat.access(pool,c.conversationId,owner)).toBeNull();
  });
  test("last admin cannot demote; leaving elects an active member and revokes leaver chat access",async()=>{
    const c=await create();await communities.join(member,c.id);
    await expect(communities.memberAction(owner,c.id,owner,"role",{role:"MEMBER"})).rejects.toMatchObject({statusCode:409});
    await communities.memberAction(owner,c.id,owner,"leave");
    expect((await communities.get(member,c.id)).community.viewerRole).toBe("ADMIN");
    expect(await chat.access(pool,c.conversationId,owner)).toBeNull();
    await expect(chat.create(owner,{type:"community",communityId:c.id})).resolves.toBeNull();
    await communities.join(owner,c.id);expect((await communities.get(owner,c.id)).community.viewerRole).toBe("MEMBER");
  });
  test("removed admins rejoin as members; bans block discovery, joining, inbox and chat",async()=>{
    const c=await create();await communities.join(member,c.id);await communities.memberAction(owner,c.id,member,"role",{role:"ADMIN"});
    await communities.memberAction(owner,c.id,member,"remove");await communities.join(member,c.id);
    expect((await communities.get(member,c.id)).community.viewerRole).toBe("MEMBER");
    await communities.memberAction(owner,c.id,member,"ban",{reason:"spam"});
    expect((await communities.members(owner,c.id,{limit:10},true)).bans).toHaveLength(1);
    await expect(communities.join(member,c.id)).rejects.toMatchObject({statusCode:404});
    expect((await communities.list(member,{limit:10})).communities).toHaveLength(0);
    expect(await chat.access(pool,c.conversationId,member)).toBeNull();
    expect((await inbox.list(member,{limit:10,archived:false})).conversations).toHaveLength(0);
    await communities.memberAction(owner,c.id,member,"unban");expect(await chat.access(pool,c.conversationId,member)).toBeNull();
    await communities.join(member,c.id);expect(await chat.access(pool,c.conversationId,member)).toMatchObject({can_send:false});
  });
  test("member-only and admin-only list/edit/delete actions reject outsiders",async()=>{
    const c=await create();
    for(const call of [()=>communities.members(other,c.id,{limit:10}),()=>communities.members(other,c.id,{limit:10},true),
      ()=>communities.requests(other,c.id,{limit:10,status:"PENDING"}),()=>communities.update(other,c.id,{name:"bad"}),()=>communities.remove(other,c.id)]){
      await expect(call()).rejects.toMatchObject({statusCode:404});
    }
    await expect(communities.memberAction(owner,c.id,owner,"ban")).rejects.toMatchObject({statusCode:409});
  });
  test("metadata updates journal realtime events transactionally; failure rolls back the update",async()=>{
    const c=await create();failEvents=true;
    await expect(communities.update(owner,c.id,{name:"not committed"})).rejects.toThrow("outbox unavailable");
    failEvents=false;expect((await state(c.id)).name).toBe("Community");
    await communities.update(owner,c.id,{description:"new"});
    expect((await pool.query("SELECT * FROM chat.event_outbox WHERE conversation_id=$1 AND event_type='conversation.updated'",[c.conversationId])).rows).toHaveLength(1);
  });
  test("empty community archives; deleted community disappears and rejects joins",async()=>{
    const c=await create();await communities.memberAction(owner,c.id,owner,"leave");
    expect((await state(c.id)).deleted_at).not.toBeNull();
    await expect(communities.join(member,c.id)).rejects.toMatchObject({statusCode:404});
  });
  test("migration is repeatable and never restores a removed creator",async()=>{
    const c=await create();await communities.join(member,c.id);await communities.memberAction(owner,c.id,member,"role",{role:"ADMIN"});
    await communities.memberAction(member,c.id,owner,"remove");
    await pool.query(migration("086_community_management.sql"));await pool.query(migration("086_community_management.sql"));
    expect(await chat.access(pool,c.conversationId,owner)).toBeNull();expect((await state(c.id)).member_count).toBe(1);
  });
  test("concurrent joining is serialized and stable cursor pagination does not repeat communities",async()=>{
    const c=await create();await Promise.all([communities.join(member,c.id),communities.join(member,c.id)]);
    expect((await state(c.id)).member_count).toBe(2);await create();await create();
    const first=await communities.list(other,{limit:2}),next=await communities.list(other,{limit:2,cursor:first.pagination.nextCursor});
    expect(first.pagination.hasMore).toBe(true);expect(next.communities).toHaveLength(1);
    expect(new Set([...first.communities,...next.communities].map(x=>x.id)).size).toBe(3);
  });
  test("suggestions exclude creators and joined members while my communities retains them",async()=>{
    const c=await create();
    expect((await communities.list(owner,{limit:10})).communities).toHaveLength(0);
    expect((await communities.list(owner,{limit:10},true)).communities.map(x=>x.id)).toEqual([c.id]);
    expect((await communities.list(member,{limit:10})).communities.map(x=>x.id)).toEqual([c.id]);
    await communities.join(member,c.id);
    expect((await communities.list(member,{limit:10})).communities).toHaveLength(0);
    expect((await communities.list(member,{limit:10},true)).communities.map(x=>x.id)).toEqual([c.id]);
  });
  test("approval suggestions remain until acceptance, then move to my communities",async()=>{
    const c=await create("APPROVAL"),r=await communities.join(member,c.id);
    expect((await communities.list(member,{limit:10})).communities.map(x=>x.id)).toEqual([c.id]);
    expect((await communities.list(member,{limit:10},true)).communities).toHaveLength(0);
    await communities.review(owner,c.id,r.requestId,"ACCEPTED");
    expect((await communities.list(member,{limit:10})).communities).toHaveLength(0);
    expect((await communities.list(member,{limit:10},true)).communities.map(x=>x.id)).toEqual([c.id]);
  });
  test('suggestions expose only the viewer pending JOIN request, not invitations or other users',async()=>{
    const c=await create('APPROVAL');
    const suggestion=async user=>(await communities.list(user,{limit:10})).communities.find(x=>x.id===c.id);
    expect(await suggestion(member)).toMatchObject({joinRequestStatus:null,joinRequestId:null});
    const request=await communities.join(member,c.id);
    expect(await suggestion(member)).toMatchObject({joinRequestStatus:'PENDING',joinRequestId:request.requestId});
    expect(await suggestion(other)).toMatchObject({joinRequestStatus:null,joinRequestId:null});
    await communities.invite(owner,c.id,other);
    expect(await suggestion(other)).toMatchObject({joinRequestStatus:null,joinRequestId:null});
    expect((await communities.get(member,c.id)).community).not.toHaveProperty('joinRequestStatus');
    expect((await communities.list(owner,{limit:10},true)).communities[0]).not.toHaveProperty('joinRequestId');
  });
  test.each(['REJECTED','CANCELLED'])('suggestions clear %s request and expose a new pending retry',async status=>{
    const c=await create('APPROVAL'),request=await communities.join(member,c.id);
    await communities.review(status==='CANCELLED'?member:owner,c.id,request.requestId,status,status==='CANCELLED');
    expect((await communities.list(member,{limit:10})).communities[0]).toMatchObject({joinRequestStatus:null,joinRequestId:null});
    const retry=await communities.join(member,c.id);
    expect((await communities.list(member,{limit:10})).communities[0]).toMatchObject({joinRequestStatus:'PENDING',joinRequestId:retry.requestId});
  });
  test.each(["leave","remove"])("%s restores suggestions but not active membership",async action=>{
    const c=await create();await communities.join(member,c.id);
    await communities.memberAction(action==="leave"?member:owner,c.id,member,action);
    expect((await communities.list(member,{limit:10})).communities.map(x=>x.id)).toEqual([c.id]);
    expect((await communities.list(member,{limit:10},true)).communities).toHaveLength(0);
  });
  test("suggestion filtering precedes search and pagination without hiding eligible results",async()=>{
    const joined=await create();await communities.join(member,joined.id);
    const eligible=[await create(),await create(),await create()];
    for(const c of eligible)await communities.update(owner,c.id,{name:"Eligible community"});
    const first=await communities.list(member,{limit:2,search:"Eligible"});
    expect(first.communities).toHaveLength(2);expect(first.pagination.hasMore).toBe(true);
    const next=await communities.list(member,{limit:2,search:"Eligible",cursor:first.pagination.nextCursor});
    expect(next.communities).toHaveLength(1);expect(next.pagination.hasMore).toBe(false);
    expect(new Set([...first.communities,...next.communities].map(x=>x.id))).toEqual(new Set(eligible.map(x=>x.id)));
    expect((await communities.list(member,{limit:10},true)).communities.map(x=>x.id)).toEqual([joined.id]);
  });
  test.each(["OPEN","APPROVAL"])("admin invitation to %s waits for recipient acceptance and grants MEMBER only",async mode=>{
    const c=await create(mode),{invitation}=await communities.invite(owner,c.id,member);
    expect(invitation).toMatchObject({communityId:c.id,userId:member,invitedBy:owner,status:"PENDING"});
    expect((await state(c.id)).member_count).toBe(1);expect(await chat.access(pool,c.conversationId,member)).toBeNull();
    expect((await communities.get(member,c.id)).community.viewerRole).toBeNull();
    const list=await communities.listInvitations(member,{limit:10,status:"PENDING"});
    expect(list.invitations[0]).toMatchObject({id:invitation.id,community:{id:c.id},inviter:{id:owner}});
    expect((await communities.listInvitations(other,{limit:10,status:"PENDING"})).invitations).toHaveLength(0);
    expect((await communities.listInvitations(owner,{limit:10,status:"PENDING"},c.id)).invitations).toHaveLength(1);
    const accepted=await communities.respondInvitation(member,c.id,invitation.id,"ACCEPTED");
    expect(accepted).toMatchObject({updated:true,invitation:{status:"ACCEPTED"}});
    expect((await communities.get(member,c.id)).community).toMatchObject({viewerRole:"MEMBER",conversationId:c.conversationId});
    expect((await state(c.id)).member_count).toBe(2);expect(await chat.access(pool,c.conversationId,member)).toMatchObject({can_send:false});
    expect((await communities.list(member,{limit:10})).communities).toHaveLength(0);
    expect((await communities.respondInvitation(member,c.id,invitation.id,"ACCEPTED")).updated).toBe(false);
    expect((await state(c.id)).member_count).toBe(2);
    await expect(communities.respondInvitation(member,c.id,invitation.id,"DECLINED")).rejects.toMatchObject({statusCode:409});
  });
  test("only admins invite/cancel/list and only the recipient accepts or declines",async()=>{
    const c=await create();await communities.join(other,c.id);
    await expect(communities.invite(other,c.id,member)).rejects.toMatchObject({statusCode:404});
    await expect(communities.invite(member,c.id,other)).rejects.toMatchObject({statusCode:404});
    const {invitation}=await communities.invite(owner,c.id,member);
    for(const actor of [owner,other])await expect(communities.respondInvitation(actor,c.id,invitation.id,"ACCEPTED")).rejects.toMatchObject({statusCode:404});
    await expect(communities.respondInvitation(member,c.id,invitation.id,"CANCELLED",true)).rejects.toMatchObject({statusCode:404});
    await expect(communities.listInvitations(other,{limit:10,status:"PENDING"},c.id)).rejects.toMatchObject({statusCode:404});
    expect((await communities.respondInvitation(member,c.id,invitation.id,"DECLINED")).invitation.status).toBe("DECLINED");
    expect((await state(c.id)).member_count).toBe(2);
    await expect(communities.respondInvitation(member,c.id,invitation.id,"ACCEPTED")).rejects.toMatchObject({statusCode:409});
    const again=await communities.invite(owner,c.id,member);expect(again.invitation.id).not.toBe(invitation.id);
    expect((await communities.respondInvitation(owner,c.id,again.invitation.id,"CANCELLED",true)).invitation.status).toBe("CANCELLED");
    expect((await communities.respondInvitation(owner,c.id,again.invitation.id,"CANCELLED",true)).updated).toBe(false);
  });
  test("duplicate concurrent invitations from equal admins share one pending invitation",async()=>{
    const c=await create();await communities.join(other,c.id);await communities.memberAction(owner,c.id,other,"role",{role:"ADMIN"});
    const invitations=await Promise.all([communities.invite(owner,c.id,member),communities.invite(other,c.id,member)]);
    expect(invitations[0].invitation.id).toBe(invitations[1].invitation.id);
    expect(invitations.map(r=>r.updated).sort()).toEqual([false,true]);
    await communities.respondInvitation(other,c.id,invitations[0].invitation.id,"CANCELLED",true);
  });
  test("self, inactive, existing, banned and blocked recipients are rejected",async()=>{
    const c=await create();
    await expect(communities.invite(owner,c.id,owner)).rejects.toMatchObject({statusCode:422});
    await expect(communities.invite(owner,c.id,randomUUID())).rejects.toMatchObject({statusCode:404});
    await pool.query("UPDATE auth.users SET status='INACTIVE' WHERE id=$1",[member]);
    await expect(communities.invite(owner,c.id,member)).rejects.toMatchObject({statusCode:404});
    await pool.query("UPDATE auth.users SET status='ACTIVE' WHERE id=$1",[member]);
    await communities.join(member,c.id);
    await expect(communities.invite(owner,c.id,member)).rejects.toMatchObject({statusCode:409});
    await communities.memberAction(owner,c.id,member,"ban");
    await expect(communities.invite(owner,c.id,member)).rejects.toMatchObject({statusCode:409});
    for(const pair of [[owner,other],[other,owner]]){
      await pool.query("INSERT INTO users.blocked_users VALUES($1,$2)",pair);
      await expect(communities.invite(owner,c.id,other)).rejects.toMatchObject({statusCode:404});
      await pool.query("DELETE FROM users.blocked_users");
    }
  });
  test("ban and admin demotion revoke pending invitations",async()=>{
    const c=await create(),{invitation}=await communities.invite(owner,c.id,member);
    await communities.memberAction(owner,c.id,member,"ban");
    await expect(communities.respondInvitation(member,c.id,invitation.id,"ACCEPTED")).rejects.toMatchObject({statusCode:404});
    await communities.memberAction(owner,c.id,member,"unban");
    await expect(communities.respondInvitation(member,c.id,invitation.id,"ACCEPTED")).rejects.toMatchObject({statusCode:409});
    await communities.join(other,c.id);await communities.memberAction(owner,c.id,other,"role",{role:"ADMIN"});
    const fresh=await communities.invite(owner,c.id,member);
    await communities.memberAction(other,c.id,owner,"role",{role:"MEMBER"});
    await expect(communities.respondInvitation(member,c.id,fresh.invitation.id,"ACCEPTED")).rejects.toMatchObject({statusCode:409});
  });
  test("blocking after invitation hides it and prevents acceptance",async()=>{
    const c=await create(),{invitation}=await communities.invite(owner,c.id,member);
    await pool.query("INSERT INTO users.blocked_users VALUES($1,$2)",[member,owner]);
    expect((await communities.listInvitations(member,{limit:10,status:"PENDING"})).invitations).toHaveLength(0);
    await expect(communities.respondInvitation(member,c.id,invitation.id,"ACCEPTED")).rejects.toMatchObject({statusCode:409});
  });
  test.each(["leave","remove"])("inviter %s revokes their pending invitations",async action=>{
    const c=await create();await communities.join(other,c.id);await communities.memberAction(owner,c.id,other,"role",{role:"ADMIN"});
    const {invitation}=await communities.invite(owner,c.id,member);
    await communities.memberAction(action==="leave"?owner:other,c.id,owner,action);
    await expect(communities.respondInvitation(member,c.id,invitation.id,"ACCEPTED")).rejects.toMatchObject({statusCode:409});
    expect((await state(c.id)).member_count).toBe(1);
  });
  test("community deletion revokes invitations and cross-community IDs cannot be used",async()=>{
    const c=await create(),another=await create(),{invitation}=await communities.invite(owner,c.id,member);
    await expect(communities.respondInvitation(member,another.id,invitation.id,"ACCEPTED")).rejects.toMatchObject({statusCode:404});
    await communities.remove(owner,c.id);
    expect((await communities.listInvitations(member,{limit:10,status:"PENDING"})).invitations).toHaveLength(0);
    await expect(communities.respondInvitation(member,c.id,invitation.id,"ACCEPTED")).rejects.toMatchObject({statusCode:404});
  });
  test("concurrent acceptance increments once and accepted invitations cannot rejoin after leaving",async()=>{
    const c=await create(),{invitation}=await communities.invite(owner,c.id,member);
    const accepted=await Promise.all([communities.respondInvitation(member,c.id,invitation.id,"ACCEPTED"),communities.respondInvitation(member,c.id,invitation.id,"ACCEPTED")]);
    expect(accepted.map(r=>r.updated).sort()).toEqual([false,true]);expect((await state(c.id)).member_count).toBe(2);
    await communities.memberAction(member,c.id,member,"leave");
    expect((await communities.respondInvitation(member,c.id,invitation.id,"ACCEPTED")).updated).toBe(false);
    expect((await state(c.id)).member_count).toBe(1);expect(await chat.access(pool,c.conversationId,member)).toBeNull();
  });
  test("accept cancels a pending join request; normal joining cancels stale invitations",async()=>{
    const c=await create("APPROVAL"),request=await communities.join(member,c.id),{invitation}=await communities.invite(owner,c.id,member);
    await communities.respondInvitation(member,c.id,invitation.id,"ACCEPTED");
    expect((await pool.query("SELECT status FROM community.community_member_request WHERE id=$1",[request.requestId])).rows[0].status).toBe("CANCELLED");
    await communities.update(owner,c.id,{joinType:"OPEN"});
    const second=await communities.invite(owner,c.id,other);await communities.join(other,c.id);
    await expect(communities.respondInvitation(other,c.id,second.invitation.id,"ACCEPTED")).rejects.toMatchObject({statusCode:409});
    expect((await state(c.id)).member_count).toBe(3);
  });
  test("invitation acceptance rolls back membership and decision if realtime journaling fails",async()=>{
    const c=await create(),{invitation}=await communities.invite(owner,c.id,member);failEvents=true;
    await expect(communities.respondInvitation(member,c.id,invitation.id,"ACCEPTED")).rejects.toThrow("outbox unavailable");
    failEvents=false;expect((await state(c.id)).member_count).toBe(1);
    expect(await chat.access(pool,c.conversationId,member)).toBeNull();
    expect((await communities.listInvitations(member,{limit:10,status:"PENDING"})).invitations).toHaveLength(1);
  });
  test("invitation cursor pagination and migration reapplication are stable",async()=>{
    for(let i=0;i<3;i++){const c=await create();await communities.invite(owner,c.id,member);}
    const first=await communities.listInvitations(member,{limit:2,status:"PENDING"});
    const next=await communities.listInvitations(member,{limit:2,status:"PENDING",cursor:first.pagination.nextCursor});
    expect(first.pagination.hasMore).toBe(true);expect(next.pagination.hasMore).toBe(false);
    expect(new Set([...first.invitations,...next.invitations].map(x=>x.id)).size).toBe(3);
    await pool.query(migration("091_community_invitations.sql"));
    const c=await create(),r=await communities.invite(owner,c.id,other);
    await expect(pool.query("INSERT INTO community.community_member_request(community_id,request_type,request_by,target_user_id,status) VALUES($1,'INVITE',$2,$3,'PENDING')",[c.id,owner,other])).rejects.toMatchObject({code:"23505"});
    expect(r.invitation.status).toBe("PENDING");
  });
  test("direct and group chat access is preserved by community migration",async()=>{
    const {rows:[direct]}=await pool.query("INSERT INTO chat.conversations(conversation_type,request_status) VALUES('direct','ACCEPTED') RETURNING id");
    await pool.query("INSERT INTO chat.conversation_participants VALUES($1,$2,NULL),($1,$3,NULL)",[direct.id,owner,member]);
    expect(await chat.access(pool,direct.id,member)).toMatchObject({can_send:true});
    const {rows:[g]}=await pool.query("INSERT INTO groups.groups(status) VALUES('ACTIVE') RETURNING id");
    await pool.query("INSERT INTO groups.group_members(group_id,user_id,status) VALUES($1,$2,'ACTIVE')",[g.id,member]);
    const {rows:[conv]}=await pool.query("INSERT INTO chat.conversations(conversation_type,group_id,request_status) VALUES('group',$1,'ACCEPTED') RETURNING id",[g.id]);
    expect(await chat.access(pool,conv.id,member)).toMatchObject({can_send:true});
    expect((await pool.query("SELECT * FROM chat.accessible_conversations($1)",[member])).rows).toHaveLength(2);
  });
  test('community invitation acceptance notifies inviter once with joined copy and community target',async()=>{
    const c=await create(),{invitation}=await communities.invite(owner,c.id,member);
    await communities.respondInvitation(member,c.id,invitation.id,'ACCEPTED');
    await communities.respondInvitation(member,c.id,invitation.id,'ACCEPTED');
    const list=(await notifications.list(owner,{limit:20})).notifications;
    expect(list).toHaveLength(1);expect(list[0]).toMatchObject({type:'COMMUNITY_MEMBER_JOINED',
      title:'Joined successfully',target:{type:'COMMUNITY',id:c.id},navigation:{screen:'COMMUNITY',params:{communityId:c.id}}});
    expect(list[0].body).not.toContain('message');
  });
  test('private join request notifies active admins once, links to request review, and notification failure rolls back',async()=>{
    const c=await create('APPROVAL');
    failNotifications=true;await expect(communities.join(member,c.id)).rejects.toThrow('notification outbox unavailable');
    expect((await pool.query("SELECT * FROM community.community_member_request WHERE request_type='JOIN'")).rows).toHaveLength(0);
    failNotifications=false;
    const first=await communities.join(member,c.id);await communities.join(member,c.id);
    const list=(await notifications.list(owner,{limit:20})).notifications;
    expect(list).toHaveLength(1);expect(list[0]).toMatchObject({type:'COMMUNITY_JOIN_REQUEST_RECEIVED',
      target:{type:'COMMUNITY',id:c.id},navigation:{screen:'COMMUNITY_JOIN_REQUESTS',params:{communityId:c.id,requestId:first.requestId}}});
  });
  async function notificationChat(type='community'){
    let conversationId;
    if(type==='community'){const c=await create();await communities.join(member,c.id);conversationId=c.conversationId;}
    else if(type==='direct'){
      const {rows:[c]}=await pool.query("INSERT INTO chat.conversations(conversation_type,request_status) VALUES('direct','ACCEPTED') RETURNING id");
      await pool.query('INSERT INTO chat.conversation_participants VALUES($1,$2,NULL),($1,$3,NULL)',[c.id,owner,member]);conversationId=c.id;
    }else{
      const {rows:[g]}=await pool.query("INSERT INTO groups.groups(owner_id,status) VALUES($1,'ACTIVE') RETURNING id",[owner]);
      await pool.query("INSERT INTO groups.group_members(group_id,user_id,status) VALUES($1,$2,'ACTIVE')",[g.id,member]);
      await pool.query("INSERT INTO groups.group_members(group_id,user_id,status) VALUES($1,$2,'ACTIVE')",[g.id,owner]);
      const {rows:[c]}=await pool.query("INSERT INTO chat.conversations(conversation_type,group_id,request_status) VALUES('group',$1,'ACCEPTED') RETURNING id",[g.id]);conversationId=c.id;
    }
    const sessionId=(await pool.query("INSERT INTO auth.sessions(user_id,expires_at) VALUES($1,CURRENT_TIMESTAMP+INTERVAL '1 day') RETURNING id",[member])).rows[0].id;
    const sent=await messages.send(owner,conversationId,{clientMessageId:randomUUID(),text:'Private message contents'});
    const event=(await pool.query("SELECT * FROM chat.event_outbox WHERE message_id=$1 AND event_type='message.created'",[sent.message.id])).rows[0];
    return {conversationId,sessionId,event};
  }
  test.each(['direct','group','community'])('%s messages create one inbox notification with chat navigation; SYSTEM events do not',async type=>{
    const {conversationId,event}=await notificationChat(type);
    await db.transaction(c=>createChatInboxNotifications(c,event,[member,owner]));
    await db.transaction(c=>createChatInboxNotifications(c,event,[member,owner]));
    const list=(await notifications.list(member,{limit:20})).notifications;
    expect(list).toHaveLength(1);expect(list[0]).toMatchObject({type:type==='direct'?'DIRECT_MESSAGE_RECEIVED':'GROUP_MESSAGE_RECEIVED',
      navigation:{screen:'CHAT',deepLink:`https://artictern.com/chat/${conversationId}`,params:{conversationId}}});
    expect(list[0].body).not.toContain('Private message contents');
    await pool.query("UPDATE chat.chat_messages SET message_type='SYSTEM' WHERE id=$1",[event.message_id]);
    await pool.query('DELETE FROM notification.notifications');
    await db.transaction(c=>createChatInboxNotifications(c,event,[member]));
    expect((await notifications.list(member,{limit:20})).notifications).toHaveLength(0);
  });
  test('active conversation suppresses alerts, expires automatically and cannot be set by outsider or another session owner',async()=>{
    const {conversationId,sessionId,event}=await notificationChat();
    await expect(setNotificationPresence(other,sessionId,conversationId,true)).rejects.toMatchObject({statusCode:404});
    await expect(setNotificationPresence(owner,sessionId,conversationId,true)).rejects.toMatchObject({statusCode:404});
    expect(await setNotificationPresence(member,sessionId,conversationId,true)).toMatchObject({expiresInSeconds:45});
    await db.transaction(c=>createChatInboxNotifications(c,event,[member]));
    expect((await notifications.list(member,{limit:20})).notifications).toHaveLength(0);
    await pool.query("UPDATE chat.notification_presence SET expires_at=clock_timestamp()-INTERVAL '1 second'");
    await db.transaction(c=>createChatInboxNotifications(c,event,[member]));
    expect((await notifications.list(member,{limit:20})).notifications).toHaveLength(1);
    await setNotificationPresence(member,sessionId,conversationId,false);
    expect((await pool.query('SELECT * FROM chat.notification_presence')).rows).toHaveLength(0);
  });
  test.each(['muted','archived','read','read-cursor','hidden','blocked','inactive'])('chat inbox suppresses %s recipient without affecting saved message',async state=>{
    const {conversationId,event}=await notificationChat('direct');
    if(state==='muted'||state==='archived')await pool.query(`INSERT INTO chat.conversation_settings(conversation_id,user_id,${state==='muted'?'is_muted':'is_archived'}) VALUES($1,$2,true)`,[conversationId,member]);
    if(state==='read')await pool.query('INSERT INTO chat.message_receipts(message_id,user_id,read_at) VALUES($1,$2,clock_timestamp())',[event.message_id,member]);
    if(state==='read-cursor')await inbox.read(member,conversationId,event.message_id);
    if(state==='hidden')await pool.query('INSERT INTO chat.hidden_messages(message_id,user_id) VALUES($1,$2)',[event.message_id,member]);
    if(state==='blocked')await pool.query('INSERT INTO users.blocked_users VALUES($1,$2)',[member,owner]);
    if(state==='inactive')await pool.query("UPDATE auth.users SET status='INACTIVE' WHERE id=$1",[member]);
    await db.transaction(c=>createChatInboxNotifications(c,event,[member]));
    expect((await notifications.list(member,{limit:20})).notifications).toHaveLength(0);
    expect((await pool.query('SELECT id FROM chat.chat_messages WHERE id=$1',[event.message_id])).rows).toHaveLength(1);
  });
  test('CHAT settings suppress both inbox and queued chat push; no duplicate generic push',async()=>{
    const {conversationId,sessionId,event}=await notificationChat();
    process.env.CHAT_PUSH_ENABLED='true';
    await pool.query("INSERT INTO chat.push_devices(id,user_id,session_id,platform,token,token_hash) VALUES($1,$2,$3,'android','test-token','test-hash')",[randomUUID(),member,sessionId]);
    await notifications.updatePreferences(member,[{category:'CHAT',inApp:false,push:false}]);
    await db.transaction(async c=>{await createChatInboxNotifications(c,event,[member]);await enqueueChatPush(c,event);});
    expect((await notifications.list(member,{limit:20})).notifications).toHaveLength(0);
    expect((await pool.query('SELECT * FROM chat.push_outbox')).rows).toHaveLength(0);
    await notifications.updatePreferences(member,[{category:'CHAT',inApp:true,push:true}]);
    await db.transaction(c=>enqueueChatPush(c,event));
    expect((await pool.query('SELECT * FROM chat.push_outbox')).rows).toHaveLength(1);
    await notifications.updatePreferences(member,[{category:'CHAT',push:false}]);
    const send=jest.fn();await processChatPush(send);expect(send).not.toHaveBeenCalled();
    expect((await pool.query('SELECT failure_code FROM chat.push_outbox')).rows[0].failure_code).toBe('SUPPRESSED');
    expect((await pool.query('SELECT * FROM notification.push_outbox')).rows).toHaveLength(0);
    expect(conversationId).toBeDefined();
  });
  test('SYSTEM messages never enqueue chat pushes, and focused conversation suppresses a pending job',async()=>{
    const {conversationId,sessionId,event}=await notificationChat();process.env.CHAT_PUSH_ENABLED='true';
    await pool.query("INSERT INTO chat.push_devices(id,user_id,session_id,platform,token,token_hash) VALUES($1,$2,$3,'android','test-token','test-hash')",[randomUUID(),member,sessionId]);
    await pool.query("UPDATE chat.chat_messages SET message_type='SYSTEM' WHERE id=$1",[event.message_id]);
    await db.transaction(c=>enqueueChatPush(c,event));expect((await pool.query('SELECT * FROM chat.push_outbox')).rows).toHaveLength(0);
    await pool.query("UPDATE chat.chat_messages SET message_type='TEXT' WHERE id=$1",[event.message_id]);
    await db.transaction(c=>enqueueChatPush(c,event));
    await setNotificationPresence(member,sessionId,conversationId,true);
    const send=jest.fn();await processChatPush(send);expect(send).not.toHaveBeenCalled();
    expect((await pool.query('SELECT failure_code FROM chat.push_outbox')).rows[0].failure_code).toBe('SUPPRESSED');
  });
  test('group acceptance notifies inviter once, preserves SYSTEM timeline and rolls back on journal failure',async()=>{
    const {rows:[g]}=await pool.query("INSERT INTO groups.groups(owner_id,status) VALUES($1,'ACTIVE') RETURNING id",[owner]);
    await pool.query("INSERT INTO groups.group_members(group_id,user_id,status,role) VALUES($1,$2,'ACTIVE','ADMIN')",[g.id,owner]);
    await connect(owner,member);
    const {rows:[invitation]}=await pool.query('INSERT INTO groups.group_invitations(group_id,invited_by,invited_user_id) VALUES($1,$2,$3) RETURNING id',[g.id,owner,member]);
    expect(await groups.respondToInvitation({invitationId:invitation.id,userId:other,status:'ACCEPTED'})).toBeNull();
    failNotifications=true;
    await expect(groups.respondToInvitation({invitationId:invitation.id,userId:member,status:'ACCEPTED'})).rejects.toThrow('notification outbox unavailable');
    expect((await pool.query('SELECT status FROM groups.group_invitations WHERE id=$1',[invitation.id])).rows[0].status).toBe('PENDING');
    failNotifications=false;
    await groups.respondToInvitation({invitationId:invitation.id,userId:member,status:'ACCEPTED'});
    expect((await groups.respondToInvitation({invitationId:invitation.id,userId:member,status:'ACCEPTED'})).updated).toBe(false);
    const list=(await notifications.list(owner,{limit:20})).notifications;
    expect(list).toHaveLength(1);expect(list[0]).toMatchObject({type:'GROUP_MEMBER_JOINED',title:'Joined successfully',
      navigation:{screen:'GROUP',params:{groupId:g.id}}});
    expect((await pool.query("SELECT * FROM chat.chat_messages m JOIN chat.conversations c ON c.id=m.conversation_id WHERE c.group_id=$1 AND m.message_type='SYSTEM'",[g.id])).rows).toHaveLength(1);
  });
  test('join requests create owner push jobs and resolved requests lose delayed dispatch eligibility',async()=>{
    const c=await create('APPROVAL');process.env.NOTIFICATION_PUSH_ENABLED='true';
    const sessionId=(await pool.query("INSERT INTO auth.sessions(user_id,expires_at) VALUES($1,CURRENT_TIMESTAMP+INTERVAL '1 day') RETURNING id",[owner])).rows[0].id;
    await pool.query("INSERT INTO chat.push_devices(id,user_id,session_id,platform,token,token_hash) VALUES($1,$2,$3,'android','private-test-token','private-test-hash')",[randomUUID(),owner,sessionId]);
    const request=await communities.join(member,c.id);
    const row=(await pool.query("SELECT * FROM notification.notifications WHERE type='COMMUNITY_JOIN_REQUEST_RECEIVED'")).rows[0];
    expect((await pool.query('SELECT * FROM notification.push_outbox WHERE notification_id=$1',[row.id])).rows).toHaveLength(1);
    expect(await notificationDeliveryAllowed(pool,row)).toBe(true);
    await pool.query("UPDATE community.community_member_request SET status='ACCEPTED' WHERE id=$1",[request.requestId]);
    expect(await notificationDeliveryAllowed(pool,row)).toBe(false);
  });
  test('chat inbox journal failure rolls back notification and allows one retry',async()=>{
    const {event}=await notificationChat();failNotifications=true;
    await expect(db.transaction(c=>createChatInboxNotifications(c,event,[member]))).rejects.toThrow('notification outbox unavailable');
    expect((await pool.query('SELECT * FROM notification.notifications')).rows).toHaveLength(0);
    failNotifications=false;await db.transaction(c=>createChatInboxNotifications(c,event,[member]));
    await db.transaction(c=>createChatInboxNotifications(c,event,[member]));
    expect((await notifications.list(member,{limit:20})).notifications).toHaveLength(1);
  });
});
