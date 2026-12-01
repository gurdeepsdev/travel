import {jest} from '@jest/globals';
import express from 'express';
import request from 'supertest';
import pg from 'pg';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {userInfo} from 'node:os';
import {randomUUID} from 'node:crypto';
let directory,pool,caller,peer,conversation,group,message;
const emit=jest.fn(),push=jest.fn();
const db={query:(...args)=>pool.query(...args),transaction:async fn=>{
  const c=await pool.connect();try{await c.query('BEGIN');const r=await fn(c);await c.query('COMMIT');return r;}
  catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
}};
jest.unstable_mockModule('../../../src/database/database-manager.js',()=>({default:db}));
jest.unstable_mockModule('../../../src/realtime/realtime-server.js',()=>({emitUserEvent:emit}));
jest.unstable_mockModule('../../../src/realtime/chat-push.worker.js',()=>({enqueueChatPush:push}));
jest.unstable_mockModule('../../../src/modules/chat/chat-attachment-upload.js',()=>({uploadChatAttachment:(_req,_res,next)=>next()}));
jest.unstable_mockModule('../../../src/modules/chat/chat-media.service.js',()=>({decorateChatMedia:async(_c,_id,rows)=>rows,getChatPreview:jest.fn()}));
jest.unstable_mockModule('../../../src/middleware/auth.middleware.js',()=>({default:{authenticate:(req,res,next)=>{
  if(req.get('Authorization')!=='Bearer caller')return res.status(401).json({success:false});req.user={id:caller};next();
}}}));
const {default:routes}=await import('../../../src/modules/chat/chat.routes.js');
const {default:messages}=await import('../../../src/modules/chat/chat-messages.service.js');
const {default:inbox}=await import('../../../src/modules/chat/chat-inbox.service.js');
const {default:events}=await import('../../../src/modules/chat/chat-events.service.js');
const {processChatEvents}=await import('../../../src/realtime/chat-outbox.worker.js');
const app=express();app.use(express.json());app.use('/api/v1/chat',routes);
app.use((e,_req,res,_next)=>res.status(e.statusCode??500).json({code:e.code,message:e.message}));
const api=(id=conversation,body)=>{const r=request(app).post(`/api/v1/chat/conversations/${id}/clear`).set('Authorization','Bearer caller');return body===undefined?r:r.send(body);};
const history=user=>messages.history(user,conversation,{limit:50});
const migration=name=>readFileSync(new URL(`../../../src/database/migrations/${name}`,import.meta.url),'utf8');

(process.env.RUN_CLEAR_CHAT_DB_TESTS==='1'?describe:describe.skip)('personal clear chat on isolated PostgreSQL',()=>{
  beforeAll(async()=>{
    directory=mkdtempSync('/tmp/artictern-clear-chat-');
    execFileSync('initdb',['-D',`${directory}/data`,'--auth=trust','--no-locale','--encoding=UTF8'],{stdio:'pipe'});
    execFileSync('pg_ctl',['-D',`${directory}/data`,'-l',`${directory}/pg.log`,'-o',`-k ${directory} -h ''`,'-w','start'],{stdio:'pipe'});
    pool=new pg.Pool({host:directory,user:userInfo().username,database:'postgres'});
    await pool.query(`CREATE SCHEMA auth;CREATE SCHEMA users;CREATE SCHEMA chat;CREATE SCHEMA groups;CREATE SCHEMA community;CREATE SCHEMA media;
      CREATE TABLE auth.users(id uuid PRIMARY KEY,status text);
      CREATE TABLE users.profiles(user_id uuid,username text,display_name text,profile_photo_asset_id uuid,deleted_at timestamp);
      CREATE TABLE users.blocked_users(user_id uuid,blocked_user_id uuid);
      CREATE TABLE groups.groups(id uuid PRIMARY KEY,name text,cover_asset_id uuid,status text,deleted_at timestamp);
      CREATE TABLE groups.group_members(id uuid DEFAULT gen_random_uuid(),group_id uuid,user_id uuid,status text);
      CREATE TABLE community.communities(id uuid PRIMARY KEY,owner_id uuid,name text,icon_asset_id uuid,deleted_at timestamp);
      CREATE TABLE community.community_members(id uuid DEFAULT gen_random_uuid(),community_id uuid,user_id uuid,role text,status text);
      CREATE TABLE community.community_bans(community_id uuid,banned_user_id uuid);
      CREATE TABLE chat.conversations(id uuid PRIMARY KEY,conversation_type text,group_id uuid,community_id uuid,request_status text DEFAULT 'ACCEPTED',requested_by uuid,last_message_id uuid,deleted_at timestamp,created_at timestamp DEFAULT clock_timestamp(),updated_at timestamp DEFAULT clock_timestamp());
      CREATE TABLE chat.conversation_participants(conversation_id uuid,user_id uuid,left_at timestamp);
      CREATE TABLE chat.chat_messages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),conversation_id uuid,sent_by uuid,message_type text,message_content text,client_message_id uuid,client_payload_hash text,reply_to_message_id uuid,itinerary_id uuid,deleted_at timestamp,created_at timestamp DEFAULT clock_timestamp(),edited_at timestamp);
      CREATE TABLE chat.hidden_messages(message_id uuid,user_id uuid,PRIMARY KEY(message_id,user_id));
      CREATE TABLE chat.message_reactions(id uuid DEFAULT gen_random_uuid(),message_id uuid,user_id uuid,reaction text);
      CREATE TABLE chat.message_receipts(message_id uuid,user_id uuid,delivered_at timestamp,read_at timestamp);
      CREATE TABLE chat.message_assets(message_id uuid,asset_id uuid,display_order int);
      CREATE TABLE media.assets(id uuid PRIMARY KEY,storage_key text,storage_provider text,mime_type text,file_size int,is_public boolean,processing_status text,deleted_at timestamp);
      CREATE TABLE chat.conversation_settings(conversation_id uuid,user_id uuid,is_muted boolean DEFAULT false,is_archived boolean DEFAULT false,last_read_at timestamp,last_read_id uuid);
      CREATE TABLE chat.event_outbox(id bigserial PRIMARY KEY,conversation_id uuid,message_id uuid,event_type text,created_at timestamptz DEFAULT clock_timestamp(),processed_at timestamptz);`);
    const access=migration('086_community_management.sql').match(/CREATE OR REPLACE FUNCTION chat\.accessible_conversations[\s\S]*?\$\$;/)[0];
    await pool.query(access);
    for(const name of ['078_chat_event_replay.sql','079_chat_conversation_event_sequence.sql','085_chat_private_clear_events.sql'])await pool.query(migration(name));
  },30000);
  afterAll(async()=>{await pool?.end();if(directory){try{execFileSync('pg_ctl',['-D',`${directory}/data`,'-m','fast','-w','stop'],{stdio:'pipe'});}finally{rmSync(directory,{recursive:true,force:true});}}});
  beforeEach(async()=>{
    emit.mockClear();push.mockClear();
    await pool.query('TRUNCATE auth.users,users.profiles,users.blocked_users,groups.groups,groups.group_members,community.communities,community.community_members,community.community_bans,chat.conversations,chat.conversation_participants,chat.chat_messages,chat.hidden_messages,chat.message_reactions,chat.message_receipts,chat.message_assets,media.assets,chat.conversation_settings,chat.event_outbox,chat.event_cursors,chat.user_events CASCADE');
    caller=randomUUID();peer=randomUUID();conversation=randomUUID();group=randomUUID();message=randomUUID();
    await pool.query("INSERT INTO auth.users VALUES($1,'ACTIVE'),($2,'ACTIVE')",[caller,peer]);
    await pool.query("INSERT INTO users.profiles(user_id,username) VALUES($1,'caller'),($2,'peer')",[caller,peer]);
    await pool.query("INSERT INTO groups.groups(id,name,status) VALUES($1,'Group','ACTIVE')",[group]);
    await pool.query("INSERT INTO groups.group_members(group_id,user_id,status) VALUES($1,$2,'ACTIVE'),($1,$3,'ACTIVE')",[group,caller,peer]);
    await pool.query("INSERT INTO chat.conversations(id,conversation_type,group_id) VALUES($1,'group',$2)",[conversation,group]);
    await pool.query("INSERT INTO chat.chat_messages(id,conversation_id,sent_by,message_type,message_content) VALUES($1,$2,$3,'TEXT','Before clear')",[message,conversation,peer]);
  });
  test.each(['direct','group'])('clear %s is personal, idempotent, leaves new messages visible and inbox consistent',async type=>{
    if(type==='direct'){await pool.query("UPDATE chat.conversations SET conversation_type='direct',group_id=NULL");await pool.query('INSERT INTO chat.conversation_participants VALUES($1,$2,NULL),($1,$3,NULL)',[conversation,caller,peer]);}
    expect((await inbox.list(caller,{limit:20,archived:false})).conversations[0].unreadCount).toBe(1);
    const response=await api();expect(response.status).toBe(200);expect(response.body.data).toEqual({conversationId:conversation,cleared:true});
    expect((await history(caller)).messages).toEqual([]);expect((await history(peer)).messages.map(m=>m.id)).toEqual([message]);
    expect((await inbox.list(caller,{limit:20,archived:false})).conversations[0]).toMatchObject({lastMessage:null,unreadCount:0});
    await api();expect((await pool.query("SELECT target_user_id FROM chat.event_outbox WHERE event_type='conversation.cleared'")).rows).toEqual([{target_user_id:caller}]);
    const next=await messages.send(peer,conversation,{text:'After clear',clientMessageId:randomUUID()});
    expect((await history(caller)).messages.map(m=>m.id)).toEqual([next.message.id]);
    expect((await inbox.list(caller,{limit:20,archived:false})).conversations[0].unreadCount).toBe(1);
    expect((await pool.query('SELECT id FROM chat.chat_messages WHERE id=$1',[message])).rows).toHaveLength(1);
  });
  test('clear event is private, replayable and does not enqueue push',async()=>{
    await api();await processChatEvents();
    expect(emit).toHaveBeenCalledTimes(1);expect(emit).toHaveBeenCalledWith(caller,'chat.updated',expect.objectContaining({type:'conversation.cleared',messageId:null}));
    expect(push).not.toHaveBeenCalled();
    expect((await events.replay(caller,{after:'0',limit:20})).events).toEqual([expect.objectContaining({type:'conversation.cleared'})]);
    expect((await events.replay(peer,{after:'0',limit:20})).events).toEqual([]);
  });
  test('concurrent send and clear serialize without deleting the new message for other users',async()=>{
    const [sent,cleared]=await Promise.all([messages.send(peer,conversation,{text:'Concurrent message',clientMessageId:randomUUID()}),api()]);
    expect(cleared.status).toBe(200);
    const callerIds=(await history(caller)).messages.map(m=>m.id),peerIds=(await history(peer)).messages.map(m=>m.id);
    expect(callerIds).not.toContain(message);expect(peerIds).toEqual(expect.arrayContaining([message,sent.message.id]));
    expect(callerIds.every(id=>id===sent.message.id)).toBe(true);
    const hidden=(await pool.query('SELECT message_id FROM chat.hidden_messages WHERE user_id=$1 AND message_id=$2',[caller,sent.message.id])).rows;
    expect(callerIds.includes(sent.message.id)).toBe(hidden.length===0);
  });
  test('preserves membership, settings, reactions, receipts and media; hides attachment access only for caller',async()=>{
    const asset=randomUUID();await pool.query("INSERT INTO media.assets VALUES($1,'chat/test.jpg','local','image/jpeg',123,false,'READY',NULL)",[asset]);
    await pool.query('INSERT INTO chat.message_assets VALUES($1,$2,1)',[message,asset]);
    await pool.query("INSERT INTO chat.message_reactions(message_id,user_id,reaction) VALUES($1,$2,'👍')",[message,peer]);
    await pool.query('INSERT INTO chat.message_receipts VALUES($1,$2,now(),now())',[message,peer]);
    await pool.query('INSERT INTO chat.conversation_settings(conversation_id,user_id,is_muted,is_archived) VALUES($1,$2,true,true)',[conversation,caller]);
    const tables=['groups.group_members','chat.conversation_settings','chat.message_reactions','chat.message_receipts','chat.message_assets','media.assets'];
    const snapshot=async()=>{const s={};for(const t of tables)s[t]=(await pool.query(`SELECT row_to_json(t) AS row FROM ${t} t ORDER BY row_to_json(t)::text`)).rows;return s;};
    const before=await snapshot();await api();expect(await snapshot()).toEqual(before);
    await expect(messages.attachment(caller,conversation,message,asset)).rejects.toMatchObject({statusCode:404,code:'CHAT.ASSET_NOT_FOUND'});
    await expect(messages.attachment(peer,conversation,message,asset)).resolves.toMatchObject({mimeType:'image/jpeg'});
  });
  test('denies unauthenticated, removed, outsider and unsupported community access; strict identity cannot be overridden',async()=>{
    expect((await request(app).post(`/api/v1/chat/conversations/${conversation}/clear`)).status).toBe(401);
    expect((await api('invalid')).status).toBe(400);expect((await api(conversation,{userId:peer})).status).toBe(400);
    await pool.query("UPDATE groups.group_members SET status='REMOVED' WHERE user_id=$1",[caller]);expect((await api()).status).toBe(404);
    await pool.query('DELETE FROM groups.group_members WHERE user_id=$1',[caller]);expect((await api()).status).toBe(404);
    const community=randomUUID();await pool.query("INSERT INTO community.communities(id,owner_id) VALUES($1,$2)",[community,peer]);
    await pool.query("INSERT INTO community.community_members(community_id,user_id,status,role) VALUES($1,$2,'ACTIVE','MEMBER')",[community,caller]);
    await pool.query("UPDATE chat.conversations SET conversation_type='community',group_id=NULL,community_id=$1",[community]);
    expect((await api()).body.code).toBe('CHAT.CLEAR_NOT_ALLOWED');
    expect((await pool.query('SELECT * FROM chat.hidden_messages')).rows).toHaveLength(0);
  });
  test('migration is repeatable and failure to journal rolls back hiding',async()=>{
    await pool.query(migration('085_chat_private_clear_events.sql'));
    await pool.query(`CREATE FUNCTION chat.fail_clear() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test journal failure';END;$$;CREATE TRIGGER fail_clear BEFORE INSERT ON chat.event_outbox FOR EACH ROW EXECUTE FUNCTION chat.fail_clear();`);
    try{expect((await api()).status).toBe(500);expect((await pool.query('SELECT * FROM chat.hidden_messages')).rows).toHaveLength(0);expect((await history(caller)).messages).toHaveLength(1);}
    finally{await pool.query('DROP TRIGGER fail_clear ON chat.event_outbox;DROP FUNCTION chat.fail_clear();');}
  });
});
