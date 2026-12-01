import {jest} from '@jest/globals';
import express from 'express';
import request from 'supertest';
import pg from 'pg';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {userInfo} from 'node:os';
import {randomUUID} from 'node:crypto';

let directory,pool,viewer,peer,conversation,message,group;
jest.unstable_mockModule('../../../src/database/database-manager.js',()=>({default:{transaction:async fn=>{
  const c=await pool.connect();try{await c.query('BEGIN');const r=await fn(c);await c.query('COMMIT');return r;}
  catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
}}}));
const {registerMessageReactionRoutes}=await import('../../../src/modules/chat/chat-message-reactions.routes.js');
const {listMessageReactionsSchema}=await import('../../../src/modules/chat/chat-message-reactions.validation.js');
const app=express(),router=express.Router();app.use(express.json());
router.use((req,res,next)=>{if(req.get('Authorization')!=='Bearer viewer')return res.status(401).json({success:false});req.user={id:viewer};next();});
registerMessageReactionRoutes(router);app.use('/api/v1/chat',router);
app.use((e,_req,res,_next)=>res.status(e.statusCode??500).json({code:e.code,message:e.message}));
const api=(query='',id=message,conv=conversation)=>request(app).get(`/api/v1/chat/conversations/${conv}/messages/${id}/reactions${query}`).set('Authorization','Bearer viewer');
async function person(){const id=randomUUID();await pool.query("INSERT INTO auth.users VALUES($1,'ACTIVE')",[id]);await pool.query('INSERT INTO users.profiles(user_id,username,display_name) VALUES($1,$2,$3)',[id,'u_'+id,'Test Reactor']);return id;}
async function react(user=peer,emoji='👍',time='2026-01-01 01:00:00.123456'){
  const id=randomUUID();await pool.query('INSERT INTO chat.message_reactions VALUES($1,$2,$3,$4,$5)',[id,message,user,emoji,time]);return id;
}
async function direct(){await pool.query("UPDATE chat.conversations SET conversation_type='direct',group_id=NULL WHERE id=$1",[conversation]);await pool.query('INSERT INTO chat.conversation_participants VALUES($1,$2,NULL),($1,$3,NULL)',[conversation,viewer,peer]);}
test('reaction list validates IDs, limit, supported emoji and strict query',()=>{
  const base={params:{conversationId:randomUUID(),messageId:randomUUID()},query:{}};
  expect(listMessageReactionsSchema.parse(base).query.limit).toBe(20);
  for(const query of [{limit:0},{limit:51},{limit:1.5},{cursor:''},{reaction:'invalid'},{userId:randomUUID()}])expect(listMessageReactionsSchema.safeParse({...base,query}).success).toBe(false);
  expect(listMessageReactionsSchema.safeParse({...base,params:{...base.params,messageId:'invalid'}}).success).toBe(false);
});

(process.env.RUN_CHAT_REACTIONS_LIST_DB_TESTS==='1'?describe:describe.skip)('message reactor list on isolated PostgreSQL',()=>{
  beforeAll(async()=>{
    directory=mkdtempSync('/tmp/artictern-reactor-list-');
    execFileSync('initdb',['-D',`${directory}/data`,'--auth=trust','--no-locale','--encoding=UTF8'],{stdio:'pipe'});
    execFileSync('pg_ctl',['-D',`${directory}/data`,'-l',`${directory}/pg.log`,'-o',`-k ${directory} -h ''`,'-w','start'],{stdio:'pipe'});
    pool=new pg.Pool({host:directory,user:userInfo().username,database:'postgres'});
    await pool.query(`CREATE SCHEMA auth;CREATE SCHEMA users;CREATE SCHEMA chat;CREATE SCHEMA groups;CREATE SCHEMA community;CREATE SCHEMA media;
      CREATE TABLE auth.users(id uuid PRIMARY KEY,status text);
      CREATE TABLE users.profiles(user_id uuid PRIMARY KEY,username text,display_name text,profile_photo_asset_id uuid,deleted_at timestamp);
      CREATE TABLE users.blocked_users(user_id uuid,blocked_user_id uuid);
      CREATE TABLE media.assets(id uuid PRIMARY KEY,storage_key text,storage_provider text,is_public boolean,mime_type text,deleted_at timestamp);
      CREATE TABLE groups.groups(id uuid PRIMARY KEY,status text,deleted_at timestamp);
      CREATE TABLE groups.group_members(id uuid DEFAULT gen_random_uuid(),group_id uuid,user_id uuid,status text);
      CREATE TABLE community.communities(id uuid PRIMARY KEY,owner_id uuid,deleted_at timestamp);
      CREATE TABLE community.community_members(community_id uuid,user_id uuid,status text,role text,id uuid DEFAULT gen_random_uuid());
      CREATE TABLE community.community_bans(community_id uuid,banned_user_id uuid);
      CREATE TABLE chat.conversations(id uuid PRIMARY KEY,conversation_type text,group_id uuid,community_id uuid,request_status text DEFAULT 'ACCEPTED',deleted_at timestamp);
      CREATE TABLE chat.conversation_participants(conversation_id uuid,user_id uuid,left_at timestamp);
      CREATE TABLE chat.chat_messages(id uuid PRIMARY KEY,conversation_id uuid,deleted_at timestamp);
      CREATE TABLE chat.hidden_messages(message_id uuid,user_id uuid);
      CREATE TABLE chat.message_reactions(id uuid PRIMARY KEY,message_id uuid,user_id uuid,reaction text,created_at timestamp,UNIQUE(message_id,user_id));`);
  },30000);
  afterAll(async()=>{await pool?.end();if(directory){try{execFileSync('pg_ctl',['-D',`${directory}/data`,'-m','fast','-w','stop'],{stdio:'pipe'});}finally{rmSync(directory,{recursive:true,force:true});}}});
  beforeEach(async()=>{
    await pool.query('TRUNCATE auth.users,users.profiles,users.blocked_users,media.assets,groups.groups,groups.group_members,community.communities,community.community_members,community.community_bans,chat.conversations,chat.conversation_participants,chat.chat_messages,chat.hidden_messages,chat.message_reactions');
    viewer=await person();peer=await person();conversation=randomUUID();message=randomUUID();group=randomUUID();
    await pool.query("INSERT INTO groups.groups VALUES($1,'ACTIVE',NULL)",[group]);
    await pool.query("INSERT INTO groups.group_members(group_id,user_id,status) VALUES($1,$2,'ACTIVE'),($1,$3,'ACTIVE')",[group,viewer,peer]);
    await pool.query("INSERT INTO chat.conversations(id,conversation_type,group_id) VALUES($1,'group',$2)",[conversation,group]);
    await pool.query('INSERT INTO chat.chat_messages VALUES($1,$2,NULL)',[message,conversation]);
  });
  test('returns current reaction, name and nullable photo, with no writes',async()=>{
    const id=await react();const before=(await pool.query('SELECT * FROM chat.message_reactions')).rows;
    const r=await api();expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({conversationId:conversation,messageId:message,reactions:[{id,reaction:'👍',user:{id:peer,displayName:'Test Reactor',profilePhoto:null}}],pagination:{hasMore:false,nextCursor:null}});
    expect((await pool.query('SELECT * FROM chat.message_reactions')).rows).toEqual(before);
    await pool.query("UPDATE chat.message_reactions SET reaction='❤️',created_at=clock_timestamp() WHERE id=$1",[id]);
    expect((await api()).body.data.reactions[0].reaction).toBe('❤️');
    await pool.query('DELETE FROM chat.message_reactions WHERE id=$1',[id]);
    expect((await api()).body.data.reactions).toEqual([]);
  });
  test('requires authentication and rejects malformed IDs and cursor',async()=>{
    expect((await request(app).get(`/api/v1/chat/conversations/${conversation}/messages/${message}/reactions`)).status).toBe(401);
    expect((await api('', 'invalid')).status).toBe(400);expect((await api('?cursor=invalid')).status).toBe(400);
  });
  test('outsiders and removed group members cannot read reactor identities',async()=>{
    await react();await pool.query("UPDATE groups.group_members SET status='REMOVED' WHERE user_id=$1",[viewer]);
    expect((await api()).body.code).toBe('CHAT.CONVERSATION_NOT_FOUND');expect((await api()).status).toBe(404);
    await pool.query('DELETE FROM groups.group_members WHERE user_id=$1',[viewer]);
    expect((await api()).status).toBe(404);
  });
  test.each(['group','conversation'])('inactive/deleted %s prevents access',async kind=>{
    await react();await pool.query(kind==='group'?'UPDATE groups.groups SET deleted_at=now()':'UPDATE chat.conversations SET deleted_at=now()');
    expect((await api()).status).toBe(404);
  });
  test('deleted, hidden, missing and wrong-conversation messages are unavailable',async()=>{
    await react();expect((await api('',randomUUID())).status).toBe(404);
    await pool.query('UPDATE chat.chat_messages SET conversation_id=$1',[randomUUID()]);expect((await api()).status).toBe(404);
    await pool.query('UPDATE chat.chat_messages SET conversation_id=$1,deleted_at=now()',[conversation]);expect((await api()).status).toBe(404);
    await pool.query('UPDATE chat.chat_messages SET deleted_at=NULL');
    await pool.query('INSERT INTO chat.hidden_messages VALUES($1,$2)',[message,viewer]);expect((await api()).status).toBe(404);
  });
  test('direct chats require current participation, no blocking and accepted request',async()=>{
    await direct();await react();expect((await api()).status).toBe(200);
    await pool.query("UPDATE chat.conversations SET request_status='PENDING'");expect((await api()).status).toBe(403);
    await pool.query("UPDATE chat.conversations SET request_status='ACCEPTED'");
    await pool.query('INSERT INTO users.blocked_users VALUES($1,$2)',[peer,viewer]);expect((await api()).status).toBe(404);
    await pool.query('TRUNCATE users.blocked_users');await pool.query('UPDATE chat.conversation_participants SET left_at=now() WHERE user_id=$1',[viewer]);
    expect((await api()).status).toBe(404);
  });
  test('community member can read without send permission; banned/removed member cannot',async()=>{
    const community=randomUUID();await pool.query('INSERT INTO community.communities VALUES($1,$2,NULL)',[community,peer]);
    await pool.query("INSERT INTO community.community_members(community_id,user_id,status,role) VALUES($1,$2,'ACTIVE','member')",[community,viewer]);
    await pool.query("UPDATE chat.conversations SET conversation_type='community',group_id=NULL,community_id=$1",[community]);
    await react();expect((await api()).status).toBe(200);
    await pool.query('INSERT INTO community.community_bans VALUES($1,$2)',[community,viewer]);expect((await api()).status).toBe(404);
    await pool.query('TRUNCATE community.community_bans');await pool.query("UPDATE community.community_members SET status='REMOVED'");expect((await api()).status).toBe(404);
  });
  test('pagination handles tied microsecond timestamps and emoji filtering',async()=>{
    for(let i=0;i<5;i++)await react(await person(),i%2?'❤️':'👍');
    const ids=[];let cursor=null;
    do{const r=await api('?limit=2'+(cursor?'&cursor='+encodeURIComponent(cursor):''));expect(r.status).toBe(200);ids.push(...r.body.data.reactions.map(x=>x.id));cursor=r.body.data.pagination.nextCursor;}while(cursor);
    expect(ids).toHaveLength(5);expect(new Set(ids).size).toBe(5);
    const filtered=await api('?reaction='+encodeURIComponent('❤️'));expect(filtered.body.data.reactions).toHaveLength(2);
    expect(filtered.body.data.reactions.every(r=>r.reaction==='❤️')).toBe(true);
    expect((await api('?reaction='+encodeURIComponent('🙏'))).body.data.reactions).toEqual([]);
  });
  test('maps own reaction and safely handles absent/deleted/non-image profile photos',async()=>{
    await react(viewer);const asset=randomUUID();
    await pool.query("INSERT INTO media.assets VALUES($1,'profiles/test.png','local',false,'image/png',NULL)",[asset]);
    await pool.query('UPDATE users.profiles SET profile_photo_asset_id=$1 WHERE user_id=$2',[asset,viewer]);
    expect((await api()).body.data.reactions[0].user.profilePhoto).toMatchObject({assetId:asset,url:`/api/v1/media/assets/${asset}/content`});
    await pool.query('UPDATE media.assets SET deleted_at=now()');expect((await api()).body.data.reactions[0].user.profilePhoto).toBeNull();
    await pool.query("UPDATE media.assets SET deleted_at=NULL,mime_type='application/pdf'");expect((await api()).body.data.reactions[0].user.profilePhoto).toBeNull();
  });
  test('inactive/deleted and blocked reactors are omitted without changing stored reactions',async()=>{
    const active=await person(),inactive=await person(),deleted=await person(),blocked=await person(),reverse=await person();
    for(const user of [active,inactive,deleted,blocked,reverse])await react(user);
    await pool.query("UPDATE auth.users SET status='SUSPENDED' WHERE id=$1",[inactive]);
    await pool.query('UPDATE users.profiles SET deleted_at=now() WHERE user_id=$1',[deleted]);
    await pool.query('INSERT INTO users.blocked_users VALUES($1,$2),($3,$1)',[viewer,blocked,reverse]);
    const r=await api();expect(r.body.data.reactions.map(x=>x.user.id)).toEqual([active]);
    expect((await pool.query('SELECT * FROM chat.message_reactions')).rows).toHaveLength(5);
  });
});
