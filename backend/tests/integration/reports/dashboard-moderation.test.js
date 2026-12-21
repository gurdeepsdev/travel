import {jest} from '@jest/globals';
import pg from 'pg';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import {generateKeyPairSync,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {userInfo} from 'node:os';
let pool,directory,actor,owner,other,post,comment,reply,message,conversation,asset,failAudit=false,failEffects=false;
const database={query:(...args)=>pool.query(...args),transaction:async fn=>{
  const client=await pool.connect();try{await client.query('BEGIN');const result=await fn({query:(sql,args)=>{
    if(failAudit&&sql.includes('INSERT INTO users.dashboard_moderation_access_audit'))throw Error('audit failed');
    if(failEffects&&sql.includes('INSERT INTO users.dashboard_moderation_effects'))throw Error('outbox failed');
    return client.query(sql,args);
  }});await client.query('COMMIT');return result;}catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
}};
jest.unstable_mockModule('../../../src/database/database-manager.js',()=>({default:database}));
jest.unstable_mockModule('../../../src/modules/users/repositories/profiles.repository.js',()=>({default:{findByUserId:async id=>({user_id:id})}}));
const {default:router}=await import('../../../src/modules/moderation/dashboard/routes.js');
const {default:errors}=await import('../../../src/middleware/error.middleware.js');
const {default:sessions}=await import('../../../src/modules/auth/services/session.service.js');
const {default:authContext}=await import('../../../src/modules/auth/services/auth-context.service.js');
const {assertAccountAllowed,withAccountAccess}=await import('../../../src/modules/auth/services/account-access.service.js');
const {processModerationEffects,disconnectRestrictedSockets}=await import('../../../src/modules/moderation/dashboard/effects.js');
const {requestDigest}=await import('../../../src/modules/users/visit-review/dashboard-auth.js');
const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048}),saved={...process.env};
const permissions=['moderation:posts:remove','moderation:comments:remove','moderation:messages:remove','moderation:users:suspend','moderation:users:freeze'];
const prefix='/api/v1/integrations/dashboard/app-moderation',app=express();app.use(express.json());app.use(prefix,router);app.use(errors);
const input=(action='REMOVE',extra={})=>({action,reason:'Explicit moderation test',idempotencyKey:randomUUID(),...extra});
function call(type,id,body=input(),claims={},options={}){
  const path=`${prefix}/${type}/${id}/actions`,method='POST';
  const token=jwt.sign({type:'moderation-service',role:'admin',scope:'moderation:execute',requestHash:requestDigest({method,originalUrl:path,body}),...claims},privateKey,
    {algorithm:'RS256',issuer:'moderation-uat',audience:'artictern-moderation',subject:'1',expiresIn:60,jwtid:randomUUID(),...options});
  return request(app).post(path).set('Authorization',`Bearer ${token}`).send(body);
}
const migration=readFileSync(new URL('../../../src/database/migrations/106_dashboard_moderation.sql',import.meta.url),'utf8');
(process.env.RUN_DASHBOARD_MODERATION_DB_TESTS==='1'?describe:describe.skip)('explicit dashboard moderation on isolated PostgreSQL',()=>{
  beforeAll(async()=>{
    directory=mkdtempSync('/tmp/artictern-moderation-');execFileSync('initdb',['-D',`${directory}/data`,'--auth=trust','--no-locale','--encoding=UTF8'],{stdio:'pipe'});
    execFileSync('pg_ctl',['-D',`${directory}/data`,'-l',`${directory}/pg.log`,'-o',`-k ${directory} -h ''`,'-w','start'],{stdio:'pipe'});
    pool=new pg.Pool({host:directory,user:userInfo().username,database:'postgres'});
    await pool.query(`CREATE SCHEMA auth;CREATE SCHEMA users;CREATE SCHEMA explore;CREATE SCHEMA chat;CREATE SCHEMA media;
      CREATE TABLE auth.users(id uuid PRIMARY KEY,status text NOT NULL DEFAULT 'ACTIVE');
      CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid REFERENCES auth.users(id),refresh_token_hash text,device_name text,device_type text,ip_address text,user_agent text,expires_at timestamp);
      CREATE TABLE auth.identities(id uuid PRIMARY KEY,user_id uuid,is_primary boolean);
      CREATE TABLE explore.posts(id uuid PRIMARY KEY,user_id uuid,caption text,visibility text DEFAULT 'PUBLIC',share_count int DEFAULT 0,comment_count int DEFAULT 0,deleted_at timestamp,updated_at timestamp DEFAULT now());
      CREATE TABLE explore.post_reshare(post_id uuid,user_id uuid,shared_post_id uuid);
      CREATE TABLE media.assets(id uuid PRIMARY KEY,uploaded_by uuid,is_public boolean DEFAULT true,mime_type text,processing_status text,deleted_at timestamp);
      CREATE TABLE explore.post_assets(post_id uuid,asset_id uuid);
      CREATE TABLE explore.comments(id uuid PRIMARY KEY,post_id uuid REFERENCES explore.posts(id),user_id uuid,comment text,parent_comment_id uuid REFERENCES explore.comments(id) ON DELETE CASCADE);
      CREATE TABLE explore.comment_likes(comment_id uuid REFERENCES explore.comments(id) ON DELETE CASCADE,user_id uuid);
      CREATE TABLE chat.conversations(id uuid PRIMARY KEY);
      CREATE TABLE chat.chat_messages(id uuid PRIMARY KEY,sent_by uuid,conversation_id uuid REFERENCES chat.conversations(id),message_content text,deleted_at timestamp,group_event jsonb,change_request_id uuid);
      CREATE TABLE chat.event_outbox(id bigserial PRIMARY KEY,conversation_id uuid,message_id uuid,event_type text);
      CREATE TABLE users.report_marker(id uuid PRIMARY KEY,status text);`);
    await pool.query(readFileSync(new URL('../../../src/database/migrations/050_create_post_comment_count_trigger.sql',import.meta.url),'utf8'));
    await pool.query(migration);process.env.MODERATION_DASHBOARD_ISSUER='moderation-uat';process.env.MODERATION_DASHBOARD_PUBLIC_KEY=publicKey.export({type:'spki',format:'pem'});
  },30000);
  afterAll(async()=>{process.env=saved;await pool?.end();if(directory){try{execFileSync('pg_ctl',['-D',`${directory}/data`,'-m','fast','-w','stop'],{stdio:'pipe'});}finally{rmSync(directory,{recursive:true,force:true});}}});
  beforeEach(async()=>{
    failAudit=false;failEffects=false;
    await pool.query(`TRUNCATE auth.users,auth.sessions,auth.identities,explore.posts,explore.comments,explore.post_reshare,explore.post_assets,media.assets,chat.conversations,chat.chat_messages,chat.event_outbox,users.report_marker,users.dashboard_moderation_actions,users.dashboard_moderation_access_audit CASCADE`);
    [actor,owner,other,post,comment,reply,message,conversation,asset]=Array.from({length:9},()=>randomUUID());
    for(const id of [actor,owner,other])await pool.query('INSERT INTO auth.users(id) VALUES($1)',[id]);
    await pool.query("INSERT INTO users.dashboard_moderation_reviewers VALUES('moderation-uat','1',$1,$2,true)",[actor,permissions]);
    await pool.query("INSERT INTO explore.posts(id,user_id,caption) VALUES($1,$2,'Content must not enter audit')",[post,owner]);
    await pool.query("INSERT INTO explore.comments VALUES($1,$2,$3,'Comment',NULL),($4,$2,$3,'Reply',$1)",[comment,post,owner,reply]);
    await pool.query('INSERT INTO explore.comment_likes VALUES($1,$2)',[comment,other]);
    await pool.query("INSERT INTO media.assets(id,uploaded_by,mime_type,processing_status) VALUES($1,$2,'image/jpeg','READY')",[asset,owner]);
    await pool.query('INSERT INTO explore.post_assets VALUES($1,$2)',[post,asset]);
    await pool.query('INSERT INTO chat.conversations VALUES($1)',[conversation]);
    await pool.query("INSERT INTO chat.chat_messages(id,sent_by,conversation_id,message_content) VALUES($1,$2,$3,'Private message')",[message,owner,conversation]);
    await pool.query("INSERT INTO users.report_marker VALUES($1,'PENDING')",[randomUUID()]);
  });
  test('post removal reuses soft deletion and media visibility with durable sync; report review and other posts stay unchanged',async()=>{
    const unrelated=randomUUID();await pool.query('INSERT INTO explore.posts(id,user_id) VALUES($1,$2)',[unrelated,other]);
    const result=await call('POST',post);expect(result.status).toBe(200);expect(result.body.data.changed).toBe(true);
    expect((await pool.query('SELECT deleted_at FROM explore.posts WHERE id=$1',[post])).rows[0].deleted_at).toBeTruthy();
    expect((await pool.query('SELECT deleted_at FROM explore.posts WHERE id=$1',[unrelated])).rows[0].deleted_at).toBeNull();
    expect((await pool.query('SELECT is_public FROM media.assets')).rows[0].is_public).toBe(false);
    expect((await pool.query('SELECT kind,payload FROM users.dashboard_moderation_effects')).rows).toEqual([{kind:'STORAGE_SYNC',payload:{assetIds:[asset]}}]);
    expect((await pool.query('SELECT status FROM users.report_marker')).rows[0].status).toBe('PENDING');
    expect(JSON.stringify(result.body)).not.toContain('Content must not enter audit');
  });
  test('repost removal decrements original shares once and shared public assets remain public',async()=>{
    const original=randomUUID();await pool.query('INSERT INTO explore.posts(id,user_id,share_count) VALUES($1,$2,1)',[original,other]);
    await pool.query('INSERT INTO explore.post_reshare VALUES($1,$2,$3)',[post,owner,original]);
    await pool.query('INSERT INTO explore.post_assets VALUES($1,$2)',[original,asset]);
    const body=input();expect((await call('POST',post,body)).status).toBe(200);expect((await call('POST',post,body)).body.data.replayed).toBe(true);
    expect((await pool.query('SELECT share_count FROM explore.posts WHERE id=$1',[original])).rows[0].share_count).toBe(0);
    expect((await pool.query('SELECT * FROM explore.post_reshare')).rows).toEqual([]);expect((await pool.query('SELECT is_public FROM media.assets')).rows[0].is_public).toBe(true);
  });
  test('comment removal uses existing cascades and count trigger without deleting post or unrelated comments',async()=>{
    const untouched=randomUUID();await pool.query("INSERT INTO explore.comments VALUES($1,$2,$3,'Other comment',NULL)",[untouched,post,other]);
    const body=input(),result=await call('COMMENT',comment,body);expect(result.status).toBe(200);
    expect((await pool.query('SELECT id FROM explore.comments')).rows).toEqual([{id:untouched}]);expect((await pool.query('SELECT * FROM explore.comment_likes')).rows).toEqual([]);
    expect((await pool.query('SELECT comment_count,deleted_at FROM explore.posts')).rows[0]).toEqual({comment_count:1,deleted_at:null});
    expect((await call('COMMENT',comment,body)).body.data.replayed).toBe(true);expect((await call('COMMENT',comment)).status).toBe(404);
  });
  test('message removal retains evidence and creates one existing message.deleted event, never exposing text',async()=>{
    const body=input(),result=await call('MESSAGE',message,body);expect(result.status).toBe(200);expect(JSON.stringify(result.body)).not.toContain('Private message');
    expect((await call('MESSAGE',message,body)).body.data.replayed).toBe(true);
    expect((await call('MESSAGE',message)).body.data.changed).toBe(false);
    const row=(await pool.query('SELECT message_content,deleted_at FROM chat.chat_messages')).rows[0];expect(row.message_content).toBe('Private message');expect(row.deleted_at).toBeTruthy();
    expect((await pool.query('SELECT event_type FROM chat.event_outbox')).rows).toEqual([{event_type:'message.deleted'}]);
  });
  test.each(['group_event','change_request_id'])('system message %s remains immutable',async column=>{
    await pool.query(`UPDATE chat.chat_messages SET ${column}=$1`,[column==='group_event'?{type:'NOTICE'}:randomUUID()]);
    expect((await call('MESSAGE',message)).status).toBe(403);expect((await pool.query('SELECT deleted_at FROM chat.chat_messages')).rows[0].deleted_at).toBeNull();
  });
  test('suspension revokes only target sessions, denies new issuance/refresh/access and never deletes account or report',async()=>{
    const targetSession=await sessions.create({user:{id:owner}}),otherSession=await sessions.create({user:{id:other}});
    expect((await authContext.authenticate(otherSession.accessToken)).user.id).toBe(other);
    const body=input('SUSPEND'),result=await call('USER',owner,body);expect(result.status).toBe(200);expect(result.body.data.revokedSessions).toBe(1);
    expect((await pool.query('SELECT id,status FROM auth.users WHERE id=$1',[owner])).rows[0]).toEqual({id:owner,status:'ACTIVE'});
    await expect(sessions.create({user:{id:owner}})).rejects.toMatchObject({code:'AUTH.ACCOUNT_RESTRICTED'});
    await expect(sessions.refresh({refreshToken:targetSession.refreshToken})).rejects.toBeTruthy();
    await expect(authContext.authenticate(targetSession.accessToken)).rejects.toBeTruthy();
    expect((await authContext.authenticate(otherSession.accessToken)).user.id).toBe(other);
    expect((await sessions.refresh({refreshToken:otherSession.refreshToken})).accessToken).toBeTruthy();
    expect((await call('USER',owner,body)).body.data.replayed).toBe(true);expect((await call('USER',owner,input('SUSPEND'))).status).toBe(409);
    expect((await pool.query('SELECT status FROM users.report_marker')).rows[0].status).toBe('PENDING');
  });
  test('existing forged/stale sessions cannot bypass restriction checks in access or refresh',async()=>{
    const session=await sessions.create({user:{id:owner}});const stored=(await pool.query('SELECT * FROM auth.sessions WHERE id=$1',[session.session.id])).rows[0];
    expect((await call('USER',owner,input('SUSPEND'))).status).toBe(200);
    await pool.query('INSERT INTO auth.sessions(id,user_id,refresh_token_hash,expires_at) VALUES($1,$2,$3,$4)',[stored.id,owner,stored.refresh_token_hash,stored.expires_at]);
    await expect(authContext.authenticate(session.accessToken)).rejects.toMatchObject({code:'AUTH.ACCOUNT_RESTRICTED'});
    await expect(sessions.refresh({refreshToken:session.refreshToken})).rejects.toMatchObject({code:'AUTH.ACCOUNT_RESTRICTED'});
  });
  test('freeze expiry restores issuance without worker/account deletion; active freeze can only escalate to suspension',async()=>{
    expect((await call('USER',owner,input('FREEZE',{expiresAt:new Date(Date.now()+3600000).toISOString()}))).status).toBe(200);
    await expect(assertAccountAllowed(owner)).rejects.toMatchObject({statusCode:403});
    expect((await call('USER',owner,input('FREEZE',{expiresAt:new Date(Date.now()+7200000).toISOString()}))).status).toBe(409);
    await pool.query("UPDATE users.account_moderation_restrictions SET created_at=clock_timestamp()-interval '2 hours',expires_at=clock_timestamp()-interval '1 hour'");
    await expect(assertAccountAllowed(owner)).resolves.toBeUndefined();expect((await sessions.create({user:{id:owner}})).session.user_id).toBe(owner);
    expect((await call('USER',owner,input('FREEZE',{expiresAt:new Date(Date.now()+3600000).toISOString()}))).status).toBe(200);
    expect((await call('USER',owner,input('SUSPEND'))).status).toBe(200);
    expect((await pool.query('SELECT kind,expires_at FROM users.account_moderation_restrictions')).rows[0]).toEqual({kind:'SUSPENDED',expires_at:null});
  });
  test('issuance lock serializes with restriction so concurrent new sessions are revoked',async()=>{
    let release,entered;const gate=new Promise(r=>{release=r;}),ready=new Promise(r=>{entered=r;});
    const issuance=withAccountAccess(owner,async client=>{entered();await gate;await client.query('INSERT INTO auth.sessions(id,user_id) VALUES($1,$2)',[randomUUID(),owner]);});
    await ready;const moderation=call('USER',owner,input('SUSPEND')).then(r=>r);release();await issuance;
    expect((await moderation).status).toBe(200);expect((await pool.query('SELECT * FROM auth.sessions WHERE user_id=$1',[owner])).rows).toEqual([]);
  });
  test('permission grants are exact, missing/inactive mappings and self/protected users fail closed',async()=>{
    await pool.query("UPDATE users.dashboard_moderation_reviewers SET permissions=ARRAY['moderation:posts:remove']");
    expect((await call('MESSAGE',message)).status).toBe(403);expect((await call('USER',owner,input('SUSPEND'))).status).toBe(403);
    expect((await call('POST',post)).status).toBe(200);
    await pool.query('UPDATE users.dashboard_moderation_reviewers SET permissions=$1',[permissions]);
    expect((await call('USER',actor,input('SUSPEND'))).status).toBe(403);
    await pool.query('UPDATE explore.posts SET user_id=$1,deleted_at=NULL',[actor]);expect((await call('POST',post)).status).toBe(403);
    await pool.query("INSERT INTO users.dashboard_moderation_reviewers(issuer,dashboard_user_id,backend_user_id) VALUES('moderation-uat','2',$1)",[owner]);
    expect((await call('USER',owner,input('FREEZE',{expiresAt:new Date(Date.now()+3600000).toISOString()}))).status).toBe(403);
    await pool.query('UPDATE users.dashboard_moderation_reviewers SET is_active=false');expect((await call('POST',post)).status).toBe(403);
    await pool.query('DELETE FROM users.dashboard_moderation_reviewers');expect((await call('POST',post)).status).toBe(403);
    expect((await pool.query("SELECT count(*)::int AS n FROM users.dashboard_moderation_access_audit WHERE outcome='DENIED'")).rows[0].n).toBe(7);
  });
  test('idempotency replay and simultaneous duplicate requests commit one action; reused keys cannot change target/body',async()=>{
    const body=input(),results=await Promise.all([call('MESSAGE',message,body),call('MESSAGE',message,body)]);
    expect(results.map(r=>r.status)).toEqual([200,200]);expect(results.map(r=>r.body.data.replayed).sort()).toEqual([false,true]);
    expect((await call('MESSAGE',message,{...body,reason:'Changed reason'})).status).toBe(409);expect((await call('POST',post,body)).status).toBe(409);
    expect((await pool.query('SELECT * FROM users.dashboard_moderation_actions')).rows).toHaveLength(1);
  });
  test.each([
    ['POST','REMOVE','moderation:posts:remove'],['COMMENT','REMOVE','moderation:comments:remove'],
    ['MESSAGE','REMOVE','moderation:messages:remove'],['USER','SUSPEND','moderation:users:suspend'],['USER','FREEZE','moderation:users:freeze'],
  ])('%s %s needs only its exact explicit grant %s',async(type,action,permission)=>{
    await pool.query('UPDATE users.dashboard_moderation_reviewers SET permissions=$1',[[permission]]);
    const id={POST:post,COMMENT:comment,MESSAGE:message,USER:owner}[type];
    expect((await call(type,id,input(action,action==='FREEZE'?{expiresAt:new Date(Date.now()+3600000).toISOString()}:{}))).status).toBe(200);
  });
  test('restricted/inactive backend reviewer and empty grants deny action even with a valid dashboard service token',async()=>{
    await pool.query("UPDATE auth.users SET status='INACTIVE' WHERE id=$1",[actor]);expect((await call('MESSAGE',message)).status).toBe(403);
    await pool.query("UPDATE auth.users SET status='ACTIVE' WHERE id=$1",[actor]);
    await pool.query("INSERT INTO users.account_moderation_restrictions(user_id,kind,action_id) VALUES($1,'SUSPENDED',$2)",[actor,randomUUID()]);
    expect((await call('MESSAGE',message)).status).toBe(403);
    await pool.query('DELETE FROM users.account_moderation_restrictions');await pool.query("UPDATE users.dashboard_moderation_reviewers SET permissions='{}'");
    expect((await call('MESSAGE',message)).status).toBe(403);expect((await pool.query('SELECT deleted_at FROM chat.chat_messages')).rows[0].deleted_at).toBeNull();
  });
  test.each(['POST','COMMENT','MESSAGE','USER'])('%s action audit/outbox failure rolls back target, counters, sessions and action history',async type=>{
    const id={POST:post,COMMENT:comment,MESSAGE:message,USER:owner}[type];await sessions.create({user:{id:owner}});
    const tables=['explore.posts','explore.comments','chat.chat_messages','chat.event_outbox','auth.sessions','users.account_moderation_restrictions','users.dashboard_moderation_actions','users.dashboard_moderation_effects'];
    const snapshot=()=>Promise.all(tables.map(async table=>(await pool.query(`SELECT * FROM ${table} ORDER BY 1`)).rows));const before=await snapshot();
    failAudit=true;expect((await call(type,id,input(type==='USER'?'SUSPEND':'REMOVE'))).status).toBe(500);expect(await snapshot()).toEqual(before);
    failAudit=false;if(['POST','USER'].includes(type)){failEffects=true;expect((await call(type,id,input(type==='USER'?'SUSPEND':'REMOVE'))).status).toBe(500);expect(await snapshot()).toEqual(before);}
  });
  test('durable side effects retry after failures, disconnect only active restricted users and sync storage',async()=>{
    expect((await call('POST',post)).status).toBe(200);expect((await call('USER',owner,input('SUSPEND'))).status).toBe(200);
    await expect(processModerationEffects({disconnect:async()=>{throw Error('offline');},syncStorage:async()=>{throw Error('offline');}})).rejects.toThrow('offline');
    expect((await pool.query('SELECT * FROM users.dashboard_moderation_effects WHERE processed_at IS NOT NULL')).rows).toEqual([]);
    const disconnected=[],synced=[];await processModerationEffects({disconnect:async id=>disconnected.push(id),syncStorage:async assets=>synced.push(...assets)});
    expect(disconnected).toEqual([owner]);expect(synced.map(a=>a.id)).toEqual([asset]);
    await processModerationEffects({disconnect:async()=>{throw Error('duplicate');},syncStorage:async()=>{throw Error('duplicate');}});
    const calls=[],io={of:()=>({sockets:new Map([owner,other].map(id=>[id,{data:{userId:id},disconnect:()=>calls.push(id)}]))})};
    await disconnectRestrictedSockets(io);expect(calls).toEqual([owner]);
  });
  test('invalid combinations, unknown fields, invalid expiry, token tampering and report credentials never mutate',async()=>{
    for(const [type,id,body]of [['USER',owner,input()],['POST',post,input('SUSPEND')],['USER',owner,input('FREEZE')],['POST',post,input('REMOVE',{expiresAt:new Date().toISOString()})],['POST',post,input('REMOVE',{deleteAccount:true})],['USER',owner,input('FREEZE',{expiresAt:'2020-01-01T00:00:00Z'})],['USER',owner,input('FREEZE',{expiresAt:new Date(Date.now()+31*86400000).toISOString()})]])expect((await call(type,id,body)).status).toBe(400);
    for(const claims of [{type:'reports-service'},{scope:'reports:manage'},{requestHash:'tampered'}])expect((await call('POST',post,input(),claims)).status).toBe(401);
    expect((await call('POST',post,input(),{},{audience:'artictern-reports'})).status).toBe(401);
    expect((await call('POST',randomUUID())).status).toBe(404);
    expect((await pool.query('SELECT * FROM users.dashboard_moderation_actions')).rows).toEqual([]);
    await pool.query(migration);
  });
  test('expired freeze cannot resurrect old sockets while new sessions and unrelated sockets remain connected',async()=>{
    const old=await sessions.create({user:{id:owner}});
    expect((await call('USER',owner,input('FREEZE',{expiresAt:new Date(Date.now()+3600000).toISOString()}))).status).toBe(200);
    await pool.query("UPDATE users.account_moderation_restrictions SET created_at=clock_timestamp()-interval '2 hours',expires_at=clock_timestamp()-interval '1 hour'");
    const fresh=await sessions.create({user:{id:owner}}),disconnected=[];
    const io={of:()=>({sockets:new Map([
      ['old',{data:{userId:owner,sessionId:old.session.id},disconnect:()=>disconnected.push('old')}],
      ['fresh',{data:{userId:owner,sessionId:fresh.session.id},disconnect:()=>disconnected.push('fresh')}],
      ['other',{data:{userId:other,sessionId:randomUUID()},disconnect:()=>disconnected.push('other')}],
    ])})};
    await disconnectRestrictedSockets(io);expect(disconnected).toEqual(['old']);
    await processModerationEffects({disconnect:async()=>{throw Error('Must not disconnect fresh sessions after expiry');},syncStorage:async()=>{}});
  });
});
