import {jest} from '@jest/globals';
import pg from 'pg';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import {generateKeyPairSync,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {userInfo} from 'node:os';
let pool,directory,reviewer,reporter,owner,group,community,message,post,reports,failAudit=false;
const database={query:(...args)=>pool.query(...args),transaction:async fn=>{
  const client=await pool.connect();try{await client.query('BEGIN');const value=await fn({query:(sql,args)=>{
    if(failAudit&&sql.includes('INSERT INTO users.dashboard_report_access_audit'))throw Error('audit failed');return client.query(sql,args);
  }});await client.query('COMMIT');return value;}catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
}};
jest.unstable_mockModule('../../../src/database/database-manager.js',()=>({default:database}));
jest.unstable_mockModule('../../../src/middleware/auth.middleware.js',()=>({default:{authenticate:(req,res,next)=>{
  if(!req.headers['x-test-user'])return res.sendStatus(401);req.user={id:req.headers['x-test-user']};next();
}}}));
const {default:admin}=await import('../../../src/modules/reports/dashboard/routes.js');
const {default:submission}=await import('../../../src/modules/reports/dashboard/submission.js');
const {default:errors}=await import('../../../src/middleware/error.middleware.js');
const {requestDigest}=await import('../../../src/modules/users/visit-review/dashboard-auth.js');
const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048}),saved={...process.env};
const prefix='/api/v1/integrations/dashboard/app-reports',app=express();app.use(express.json());app.use(prefix,admin);app.use('/api/v1',submission);app.use(errors);
function token(method,path,body,claims={},options={}){return jwt.sign({type:'reports-service',role:'admin',scope:'reports:manage',requestHash:requestDigest({method,originalUrl:path,body}),...claims},privateKey,
  {algorithm:'RS256',issuer:'reports-uat',audience:'artictern-reports',subject:'1',expiresIn:60,jwtid:randomUUID(),...options});}
const call=(method,suffix='',body,claims={},options={})=>{const path=prefix+suffix,signed=token(method.toUpperCase(),path,body,claims,options);const req=request(app)[method](path).set('Authorization',`Bearer ${signed}`);return body?req.send(body):req;};
const review=(type,input={})=>call('patch',`/${type}/${reports[type]}/review`,{status:'RESOLVED',expectedStatus:'PENDING',message:'Reviewed, no automated action.',...input});
const submit=(type,id,user=reporter,input={reasonCode:'SPAM',description:'Report detail'})=>request(app).post(`/api/v1/${type==='GROUP'?'groups':'communities'}/${id}/reports`).set('x-test-user',user).send(input);
const migration=readFileSync(new URL('../../../src/database/migrations/104_dashboard_reports.sql',import.meta.url),'utf8');
const historyMigration=readFileSync(new URL('../../../src/database/migrations/105_user_report_history.sql',import.meta.url),'utf8');
const all=['reports:read','reports:review','reports:messages:read'];
(process.env.RUN_DASHBOARD_REPORTS_DB_TESTS==='1'?describe:describe.skip)('five-type reports on isolated PostgreSQL',()=>{
  beforeAll(async()=>{
    directory=mkdtempSync('/tmp/artictern-reports-');execFileSync('initdb',['-D',`${directory}/data`,'--auth=trust','--no-locale','--encoding=UTF8'],{stdio:'pipe'});
    execFileSync('pg_ctl',['-D',`${directory}/data`,'-l',`${directory}/pg.log`,'-o',`-k ${directory} -h ''`,'-w','start'],{stdio:'pipe'});
    pool=new pg.Pool({host:directory,user:userInfo().username,database:'postgres'});
    await pool.query(`CREATE SCHEMA auth;CREATE SCHEMA users;CREATE SCHEMA explore;CREATE SCHEMA chat;CREATE SCHEMA groups;CREATE SCHEMA community;
      CREATE TABLE auth.users(id uuid PRIMARY KEY,status text);
      CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid,refresh_token_hash text);
      CREATE TABLE users.profiles(user_id uuid PRIMARY KEY,username text,display_name text,deleted_at timestamp);
      CREATE TABLE explore.posts(id uuid PRIMARY KEY,user_id uuid,caption text,post_type text,visibility text,deleted_at timestamp);
      CREATE TABLE chat.chat_messages(id uuid PRIMARY KEY,sent_by uuid,conversation_id uuid,message_content text,message_type text,deleted_at timestamp);
      CREATE TABLE groups.groups(id uuid PRIMARY KEY,name text,owner_id uuid,status text,deleted_at timestamp);
      CREATE TABLE groups.group_members(group_id uuid,user_id uuid,status text,PRIMARY KEY(group_id,user_id));
      CREATE TABLE community.communities(id uuid PRIMARY KEY,name text,owner_id uuid,deleted_at timestamp);
      CREATE TABLE community.community_members(community_id uuid,user_id uuid,status text,PRIMARY KEY(community_id,user_id));
      CREATE TABLE community.community_bans(community_id uuid,banned_user_id uuid);
      CREATE TABLE users.users_reports(id uuid PRIMARY KEY,reporter_user_id uuid,reported_user_id uuid,reported_post_id uuid,reason_code text,description varchar(500),
        status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','UNDER_REVIEW','RESOLVED','REJECTED')),reviewed_by uuid,reviewed_at timestamptz,resolution_note varchar(500),created_at timestamp DEFAULT '2026-12-10 12:00:00.123456',updated_at timestamptz DEFAULT now());
      CREATE TABLE chat.message_reports(id uuid PRIMARY KEY,message_id uuid,reporter_id uuid,reason_code text,description varchar(2000),status text DEFAULT 'PENDING',created_at timestamptz DEFAULT '2026-12-10T12:00:00.123456Z');`);
    await pool.query(migration);await pool.query(historyMigration);process.env.REPORTS_DASHBOARD_ISSUER='reports-uat';process.env.REPORTS_DASHBOARD_PUBLIC_KEY=publicKey.export({type:'spki',format:'pem'});
  },30000);
  afterAll(async()=>{process.env=saved;await pool?.end();if(directory){try{execFileSync('pg_ctl',['-D',`${directory}/data`,'-m','fast','-w','stop'],{stdio:'pipe'});}finally{rmSync(directory,{recursive:true,force:true});}}});
  beforeEach(async()=>{
    failAudit=false;await pool.query(`TRUNCATE auth.users,auth.sessions,users.profiles,explore.posts,chat.chat_messages,groups.groups,groups.group_members,
      community.communities,community.community_members,community.community_bans,users.users_reports,chat.message_reports,users.entity_reports,
      users.dashboard_report_reviewers,users.dashboard_report_reviews,users.dashboard_report_access_audit CASCADE`);
    [reviewer,reporter,owner,group,community,message,post]=Array.from({length:7},()=>randomUUID());
    for(const [id,name]of [[reviewer,'reviewer'],[reporter,'reporter'],[owner,'owner']]){await pool.query("INSERT INTO auth.users VALUES($1,'ACTIVE')",[id]);await pool.query('INSERT INTO users.profiles VALUES($1,$2,$2,NULL)',[id,name]);}
    await pool.query("INSERT INTO users.dashboard_report_reviewers VALUES('reports-uat','1',$1,$2,true)",[reviewer,all]);
    await pool.query("INSERT INTO auth.sessions VALUES($1,$2,'private-refresh')",[randomUUID(),reporter]);
    await pool.query("INSERT INTO explore.posts VALUES($1,$2,'Private caption','POST','PRIVATE',NULL)",[post,owner]);
    await pool.query("INSERT INTO chat.chat_messages VALUES($1,$2,$3,'Secret reported message','TEXT',NULL)",[message,owner,randomUUID()]);
    await pool.query("INSERT INTO groups.groups VALUES($1,'Test group',$2,'ACTIVE',NULL)",[group,owner]);await pool.query("INSERT INTO groups.group_members VALUES($1,$2,'ACTIVE')",[group,reporter]);
    await pool.query("INSERT INTO community.communities VALUES($1,'Test community',$2,NULL)",[community,owner]);await pool.query("INSERT INTO community.community_members VALUES($1,$2,'ACTIVE')",[community,reporter]);
    const shared=randomUUID();reports={USER:shared,POST:randomUUID(),MESSAGE:shared,GROUP:shared,COMMUNITY:randomUUID()};
    await pool.query("INSERT INTO users.users_reports(id,reporter_user_id,reported_user_id,reason_code,description) VALUES($1,$2,$3,'SPAM','Reported profile')",[reports.USER,reporter,owner]);
    await pool.query("INSERT INTO users.users_reports(id,reporter_user_id,reported_post_id,reason_code,description) VALUES($1,$2,$3,'HARASSMENT','Reported post')",[reports.POST,reporter,post]);
    await pool.query("INSERT INTO chat.message_reports(id,message_id,reporter_id,reason_code,description) VALUES($1,$2,$3,'SCAM','Reported message')",[reports.MESSAGE,message,reporter]);
    for(const [type,target]of [['GROUP',group],['COMMUNITY',community]])await pool.query("INSERT INTO users.entity_reports(id,reporter_id,target_type,target_id,reason_code,created_at) VALUES($1,$2,$3,$4,'SPAM','2026-12-10T12:00:00.123456Z')",[reports[type],reporter,type,target]);
  });
  test('one queue covers all five types, microsecond cursors and UUID collisions across sources',async()=>{
    const seen=[];let cursor;
    do{const result=await call('get',`?limit=1${cursor?'&cursor='+encodeURIComponent(cursor):''}`);expect(result.status).toBe(200);
      const data=result.body.data;seen.push(...data.reports.map(r=>r.type+':'+r.id));cursor=data.pagination.nextCursor;
    }while(cursor);
    expect(new Set(seen).size).toBe(5);
    expect((await call('get','?type=MESSAGE')).body.data.reports[0].reasonCode).toBe('SCAM');
    expect((await call('get','?search=HARASS')).body.data.reports).toHaveLength(1);
    expect((await call('get','?createdFrom=2027-01-01T00%3A00%3A00Z')).body.data.reports).toEqual([]);
    const first=await call('get','?limit=1');expect((await call('get','?type=POST&limit=1&cursor='+encodeURIComponent(first.body.data.pagination.nextCursor))).status).toBe(400);
  });
  test.each(['USER','POST','MESSAGE','GROUP','COMMUNITY'])('%s detail returns only reported target and review records',async type=>{
    const result=await call('get',`/${type}/${reports[type]}`);expect(result.status).toBe(200);expect(result.body.data.report.type).toBe(type);
    expect(result.body.data.target).toBeTruthy();expect(result.body.data.history).toEqual([]);expect(JSON.stringify(result.body)).not.toContain('private-refresh');
  });
  test('message text needs a separate grant and soft-deleted message text stays hidden',async()=>{
    await pool.query("UPDATE users.dashboard_report_reviewers SET permissions=ARRAY['reports:read']");
    const denied=await call('get',`/MESSAGE/${reports.MESSAGE}`);expect(denied.body.data.target).toEqual({id:message,contentRestricted:true});expect(JSON.stringify(denied.body)).not.toContain('Secret reported');
    await pool.query('UPDATE users.dashboard_report_reviewers SET permissions=$1',[all]);
    expect((await call('get',`/MESSAGE/${reports.MESSAGE}`)).body.data.target.text).toBe('Secret reported message');
    await pool.query('UPDATE chat.chat_messages SET deleted_at=now()');expect((await call('get',`/MESSAGE/${reports.MESSAGE}`)).body.data.target.text).toBeNull();
    expect((await pool.query('SELECT message_content_included FROM users.dashboard_report_access_audit ORDER BY created_at')).rows.map(r=>r.message_content_included)).toEqual([false,true,false]);
  });
  test.each(['USER','POST','MESSAGE','GROUP','COMMUNITY'])('%s review dismisses report only and preserves source status compatibility',async type=>{
    const result=await review(type,{status:'DISMISSED'});expect(result.status).toBe(200);expect(result.body.data.report.status).toBe('DISMISSED');expect(result.body.data.updated).toBe(true);
    const table=['USER','POST'].includes(type)?'users.users_reports':type==='MESSAGE'?'chat.message_reports':'users.entity_reports';
    const stored=(await pool.query(`SELECT status FROM ${table} WHERE id=$1`,[reports[type]])).rows[0].status;expect(stored).toBe(['USER','POST'].includes(type)?'REJECTED':'DISMISSED');
    const retry=await review(type,{status:'DISMISSED'});expect(retry.status).toBe(200);expect(retry.body.data.updated).toBe(false);
    expect((await review(type,{status:'DISMISSED',message:'Different decision note'})).status).toBe(409);
    expect((await pool.query('SELECT * FROM users.dashboard_report_reviews')).rows).toHaveLength(1);
  });
  test('under review then resolve, stale status conflicts and concurrent reviewers cannot overwrite decisions',async()=>{
    expect((await review('POST',{status:'UNDER_REVIEW'})).status).toBe(200);expect((await review('POST')).status).toBe(409);
    expect((await review('POST',{expectedStatus:'UNDER_REVIEW'})).status).toBe(200);
    const results=await Promise.all([review('GROUP'),review('GROUP',{status:'DISMISSED'})]);expect(results.map(r=>r.status).sort()).toEqual([200,409]);
    const detail=await call('get',`/POST/${reports.POST}`);expect(detail.body.data.history.map(r=>r.status)).toEqual(['RESOLVED','UNDER_REVIEW']);
  });
  test('permissions, inactive mappings, self review and default empty grants fail closed',async()=>{
    await pool.query("UPDATE users.dashboard_report_reviewers SET permissions=ARRAY['reports:read']");expect((await review('USER')).status).toBe(403);
    await pool.query("UPDATE users.dashboard_report_reviewers SET permissions=ARRAY['reports:review']");expect((await call('get')).status).toBe(403);
    await pool.query('UPDATE users.dashboard_report_reviewers SET permissions=$1,backend_user_id=$2',[all,owner]);expect((await review('USER')).status).toBe(403);expect((await review('MESSAGE')).status).toBe(403);
    await pool.query('UPDATE users.dashboard_report_reviewers SET backend_user_id=$1',[reporter]);expect((await review('POST')).status).toBe(403);
    await pool.query('UPDATE users.dashboard_report_reviewers SET is_active=false');expect((await call('get')).status).toBe(403);
    await pool.query('DELETE FROM users.dashboard_report_reviewers');
    await pool.query("INSERT INTO users.dashboard_report_reviewers(issuer,dashboard_user_id,backend_user_id) VALUES('reports-uat','1',$1)",[reviewer]);expect((await call('get')).status).toBe(403);
  });
  test('reviews never suspend/delete content, accounts, memberships or sessions; failed audit rolls back review',async()=>{
    const tables=['auth.users','auth.sessions','users.profiles','explore.posts','chat.chat_messages','groups.groups','groups.group_members','community.communities','community.community_members'];
    const snapshot=()=>Promise.all(tables.map(async table=>(await pool.query(`SELECT * FROM ${table}`)).rows));const before=await snapshot();
    for(const type of Object.keys(reports))expect((await review(type)).status).toBe(200);expect(await snapshot()).toEqual(before);
    await pool.query("UPDATE users.entity_reports SET status='PENDING' WHERE id=$1",[reports.GROUP]);
    failAudit=true;const result=await review('GROUP',{message:'Audit failure test'});expect(result.status).toBe(500);
    expect((await pool.query('SELECT status FROM users.entity_reports WHERE id=$1',[reports.GROUP])).rows[0].status).toBe('PENDING');
    expect((await pool.query('SELECT * FROM users.dashboard_report_reviews WHERE message=$1',['Audit failure test'])).rows).toEqual([]);
    expect((await call('get')).status).toBe(500);
  });
  test('group/community submissions require active membership and exclude banned/deleted targets',async()=>{
    expect((await request(app).post(`/api/v1/groups/${group}/reports`).send({reasonCode:'SPAM'})).status).toBe(401);
    expect((await submit('GROUP',group,reviewer)).status).toBe(404);expect((await submit('COMMUNITY',community,reviewer)).status).toBe(404);
    await pool.query("UPDATE groups.group_members SET status='LEFT'");expect((await submit('GROUP',group)).status).toBe(404);
    await pool.query('INSERT INTO community.community_bans VALUES($1,$2)',[community,reporter]);expect((await submit('COMMUNITY',community)).status).toBe(404);
    await pool.query('DELETE FROM community.community_bans');await pool.query('UPDATE community.communities SET deleted_at=now()');expect((await submit('COMMUNITY',community)).status).toBe(404);
  });
  test.each(['GROUP','COMMUNITY'])('%s submission is idempotent while pending and can create a fresh report after resolution',async type=>{
    const target=type==='GROUP'?group:community;
    const duplicate=await submit(type,target);expect(duplicate.status).toBe(200);expect(duplicate.body.data.created).toBe(false);expect(duplicate.body.data.reportId).toBe(reports[type]);
    await review(type);
    const result=await Promise.all([submit(type,target),submit(type,target)]);expect(result.map(r=>r.status).sort()).toEqual([200,201]);
    expect(result[0].body.data.reportId).toBe(result[1].body.data.reportId);
    expect((await submit(type,target,reporter,{reasonCode:'SPAM',userId:owner})).status).toBe(400);
  });
  test('invalid JWT purpose, scope, method, body and report keys are rejected',async()=>{
    expect((await request(app).get(prefix)).status).toBe(401);
    expect((await call('get','',undefined,{type:'app-users-service'})).status).toBe(401);
    expect((await call('get','',undefined,{scope:'app-users:read'})).status).toBe(401);
    expect((await call('get','',undefined,{}, {audience:'artictern-app-users'})).status).toBe(401);
    for(const suffix of ['?limit=51','?cursor=bad','?type=BAD','/USER/bad'])expect((await call('get',suffix)).status).toBe(400);
    expect((await call('patch',`/USER/${reports.USER}/review`,{status:'RESOLVED',expectedStatus:'PENDING',message:' ',deleteAccount:true})).status).toBe(400);
    const path=prefix+`/USER/${reports.USER}/review`,body={status:'RESOLVED',expectedStatus:'PENDING',message:'Approved'};
    expect((await request(app).patch(path).set('Authorization',`Bearer ${token('PATCH',path,{...body,message:'Different'})}`).send(body)).status).toBe(401);
    expect((await call('get',`/POST/${reports.GROUP}`)).status).toBe(404);await pool.query(migration);
  });
  test('new group/community report rate cap does not block existing pending retries',async()=>{
    for(let index=0;index<20;index++)await pool.query("INSERT INTO users.entity_reports(reporter_id,target_type,target_id,reason_code,status) VALUES($1,'GROUP',$2,'SPAM','RESOLVED')",[reporter,randomUUID()]);
    expect((await submit('GROUP',group)).status).toBe(200);
    await pool.query("UPDATE users.entity_reports SET status='RESOLVED' WHERE id=$1",[reports.GROUP]);
    expect((await submit('GROUP',group)).status).toBe(429);
  });
  const history=(user,query='')=>call('get',`/users/${user}/history${query}`);
  test('history separates received, submitted and owned-entities with zero-filled full counts',async()=>{
    const received=await history(owner);expect(received.status).toBe(200);
    expect(received.body.data.summary).toEqual({total:3,byType:{USER:1,POST:1,MESSAGE:1,GROUP:0,COMMUNITY:0},byStatus:{PENDING:3,UNDER_REVIEW:0,RESOLVED:0,DISMISSED:0}});
    const submitted=await history(reporter,'?scope=submitted');expect(submitted.body.data.summary.total).toBe(5);
    expect(submitted.body.data.summary.byType).toEqual({USER:1,POST:1,MESSAGE:1,GROUP:1,COMMUNITY:1});
    const owned=await history(owner,'?scope=owned-entities');expect(owned.body.data.summary.total).toBe(2);
    expect(owned.body.data.reports.map(r=>r.type).sort()).toEqual(['COMMUNITY','GROUP']);
    const empty=await history(reviewer);expect(empty.status).toBe(200);expect(empty.body.data.summary.total).toBe(0);
    expect(empty.body.data.summary.byStatus).toEqual({PENDING:0,UNDER_REVIEW:0,RESOLVED:0,DISMISSED:0});
  });
  test('history pagination preserves complete counts and typed keys across UUID/time collisions',async()=>{
    const seen=[];let cursor;
    do{
      const response=await history(reporter,`?scope=submitted&limit=1${cursor?'&cursor='+encodeURIComponent(cursor):''}`);
      expect(response.status).toBe(200);expect(response.body.data.summary.total).toBe(5);
      seen.push(...response.body.data.reports.map(r=>`${r.type}:${r.id}`));cursor=response.body.data.pagination.nextCursor;
    }while(cursor);
    expect(new Set(seen).size).toBe(5);
  });
  test('history applies status/type/date filters to both summary and page and normalizes legacy dismissal',async()=>{
    await review('USER',{status:'DISMISSED'});await review('POST',{status:'UNDER_REVIEW'});await review('MESSAGE');
    const all=await history(owner);expect(all.body.data.summary.byStatus).toEqual({PENDING:0,UNDER_REVIEW:1,RESOLVED:1,DISMISSED:1});
    const dismissed=await history(owner,'?status=DISMISSED');expect(dismissed.body.data.summary.total).toBe(1);expect(dismissed.body.data.summary.byType.USER).toBe(1);
    expect(dismissed.body.data.reports[0].status).toBe('DISMISSED');
    const filtered=await history(owner,'?type=POST&status=UNDER_REVIEW');expect(filtered.body.data.summary.total).toBe(1);expect(filtered.body.data.reports[0].type).toBe('POST');
    expect((await history(owner,'?createdFrom=2027-01-01T00%3A00%3A00Z')).body.data.summary.total).toBe(0);
    expect((await history(owner,'?createdTo=2026-01-01T00%3A00%3A00Z')).body.data.summary.total).toBe(0);
    expect((await history(owner,'?scope=owned-entities&type=POST')).body.data.summary.total).toBe(0);
  });
  test('history cursors bind user, scope, filters, page size, reviewer and endpoint',async()=>{
    const first=await history(reporter,'?scope=submitted&limit=1'),cursor=encodeURIComponent(first.body.data.pagination.nextCursor);
    for(const suffix of [`/users/${owner}/history?scope=submitted&limit=1&cursor=${cursor}`,`/users/${reporter}/history?scope=received&limit=1&cursor=${cursor}`,
      `/users/${reporter}/history?scope=submitted&limit=2&cursor=${cursor}`,`/users/${reporter}/history?scope=submitted&limit=1&type=USER&cursor=${cursor}`,`?limit=1&cursor=${cursor}`])expect((await call('get',suffix)).status).toBe(400);
    await pool.query("INSERT INTO users.dashboard_report_reviewers VALUES('reports-uat','2',$1,ARRAY['reports:read'],true)",[owner]);
    expect((await call('get',`/users/${reporter}/history?scope=submitted&limit=1&cursor=${cursor}`,undefined,{}, {subject:'2'})).status).toBe(400);
  });
  test('history uses current stored ownership, retains soft-deleted target attribution and excludes unrelated entities',async()=>{
    await pool.query('UPDATE explore.posts SET deleted_at=now()');await pool.query('UPDATE groups.groups SET deleted_at=now()');await pool.query('UPDATE chat.chat_messages SET deleted_at=now()');
    expect((await history(owner)).body.data.summary.total).toBe(3);
    expect((await history(owner,'?scope=owned-entities')).body.data.summary.total).toBe(2);
    await pool.query('UPDATE groups.groups SET owner_id=$1',[reporter]);
    expect((await history(owner,'?scope=owned-entities')).body.data.summary.total).toBe(1);
    expect((await history(reporter,'?scope=owned-entities')).body.data.summary.byType.GROUP).toBe(1);
  });
  test('history is business-read-only, excludes target/message content and records scoped access audit',async()=>{
    const tables=['auth.users','auth.sessions','users.users_reports','chat.message_reports','users.entity_reports','users.dashboard_report_reviews'];
    const snapshot=()=>Promise.all(tables.map(async table=>(await pool.query(`SELECT * FROM ${table}`)).rows));const before=await snapshot();
    const response=await history(owner,'?limit=1');expect(response.status).toBe(200);
    expect(JSON.stringify(response.body)).not.toMatch(/Secret reported message|Private caption|private-refresh/);expect(await snapshot()).toEqual(before);
    const [row]=(await pool.query("SELECT * FROM users.dashboard_report_access_audit WHERE action='HISTORY'")).rows;
    expect(row).toMatchObject({target_user_id:owner,history_scope:'received',report_id:null,report_type:null,result_count:1,message_content_included:false,outcome:'SUCCESS'});
    failAudit=true;const failed=await history(owner);expect(failed.status).toBe(500);expect(failed.body).not.toHaveProperty('data');
  });
  test('history requires reports:read, audits denied/missing users and returns empty history for existing users',async()=>{
    await pool.query("UPDATE users.dashboard_report_reviewers SET permissions=ARRAY['reports:read']");expect((await history(owner)).status).toBe(200);
    expect((await history(randomUUID())).status).toBe(404);
    await pool.query("UPDATE users.dashboard_report_reviewers SET permissions=ARRAY['reports:review']");expect((await history(owner)).status).toBe(403);
    expect((await pool.query("SELECT outcome FROM users.dashboard_report_access_audit WHERE action='HISTORY' ORDER BY created_at")).rows.map(r=>r.outcome)).toEqual(['SUCCESS','NOT_FOUND','DENIED']);
  });
  test('history rejects invalid parameters and remains GET-only; migration is repeatable',async()=>{
    for(const suffix of ['/users/bad/history',`/users/${owner}/history?scope=all`,`/users/${owner}/history?limit=51`,`/users/${owner}/history?reporterId=${reporter}`,
      `/users/${owner}/history?createdFrom=2027-01-01T00%3A00%3A00Z&createdTo=2026-01-01T00%3A00%3A00Z`])expect((await call('get',suffix)).status).toBe(400);
    expect((await call('patch',`/users/${owner}/history`,{scope:'submitted'})).status).toBe(404);
    await pool.query(historyMigration);expect((await history(owner)).status).toBe(200);
  });
});
