import {jest} from '@jest/globals';
import pg from 'pg';
import express from 'express';
import request from 'supertest';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {userInfo} from 'node:os';
import sharp from 'sharp';
let pool,directory,user,other,attempt,lesson,language,failAudit=false;
const database={query:(...args)=>pool.query(...args),transaction:async callback=>{
  const client=await pool.connect();try{await client.query('BEGIN');const result=await callback({query:(sql,args)=>{
    if(failAudit&&sql.includes('INSERT INTO lingua.score_share_audit'))throw Error('private audit failed');return client.query(sql,args);
  }});await client.query('COMMIT');return result;}catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
}};
jest.unstable_mockModule('../../../src/database/database-manager.js',()=>({default:database}));
jest.unstable_mockModule('../../../src/middleware/auth.middleware.js',()=>({default:{authenticate:(req,res,next)=>{
  if(req.headers.authorization!=='Bearer app-test'||!req.headers['x-test-user'])return res.sendStatus(401);req.user={id:req.headers['x-test-user']};next();
}}}));
const {createScoreShareRouter}=await import('../../../src/modules/lingua/sharing/score-share.routes.js');
const {default:errors}=await import('../../../src/middleware/error.middleware.js');
const saved={...process.env};
const app=express();app.use(express.json());app.use('/api/v1/lingua',createScoreShareRouter());app.use(errors);
const manage=(method='post',id=attempt,actor=user,body)=>{
  const req=request(app)[method](`/api/v1/lingua/attempts/${id}/share`).set('Authorization','Bearer app-test').set('x-test-user',actor);return body===undefined?req:req.send(body);
};
const path=share=>new URL(share.url).pathname;
const migration=readFileSync(new URL('../../../src/database/migrations/108_lingua_score_shares.sql',import.meta.url),'utf8');
(process.env.RUN_LINGUA_SHARE_DB_TESTS==='1'?describe:describe.skip)('Local Lingo score sharing on isolated PostgreSQL',()=>{
  beforeAll(async()=>{
    directory=mkdtempSync('/tmp/artictern-lingua-share-');execFileSync('initdb',['-D',directory+'/data','--auth=trust','--no-locale','--encoding=UTF8'],{stdio:'pipe'});
    execFileSync('pg_ctl',['-D',directory+'/data','-l',directory+'/pg.log','-o',`-k ${directory} -h ''`,'-w','start'],{stdio:'pipe'});
    pool=new pg.Pool({host:directory,user:userInfo().username,database:'postgres'});
    await pool.query(`CREATE SCHEMA auth;CREATE SCHEMA users;CREATE SCHEMA lingua;
      CREATE TABLE auth.users(id uuid PRIMARY KEY,status text DEFAULT 'ACTIVE');
      CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid,refresh_token_hash text);
      CREATE TABLE users.profiles(user_id uuid PRIMARY KEY,display_name text,email text);
      CREATE TABLE users.account_moderation_restrictions(user_id uuid PRIMARY KEY,expires_at timestamptz);
      CREATE TABLE lingua.languages(id uuid PRIMARY KEY,name varchar(100));
      CREATE TABLE lingua.lessons(id uuid PRIMARY KEY,language_id uuid REFERENCES lingua.languages(id),title varchar(150));
      CREATE TABLE lingua.attempts(id uuid PRIMARY KEY,user_id uuid REFERENCES auth.users(id),lesson_id uuid REFERENCES lingua.lessons(id),
        status text,correct_count smallint,question_count smallint,completed_at timestamptz,quiz_order jsonb);
      CREATE TABLE lingua.attempt_answers(attempt_id uuid,secret_answer text);
      CREATE TABLE users.support_marker(id uuid PRIMARY KEY,status text);`);
    await pool.query(migration);
  },30000);
  afterAll(async()=>{process.env=saved;await pool?.end();if(directory){try{execFileSync('pg_ctl',['-D',directory+'/data','-m','fast','-w','stop'],{stdio:'pipe'});}finally{rmSync(directory,{recursive:true,force:true});}}});
  beforeEach(async()=>{
    failAudit=false;process.env.LINGUA_SCORE_SHARE_ORIGIN='https://apitest.artictern.com';
    await pool.query('TRUNCATE auth.users,auth.sessions,users.profiles,users.account_moderation_restrictions,lingua.languages,lingua.lessons,lingua.attempts,lingua.attempt_answers,lingua.score_share_audit,users.support_marker CASCADE');
    [user,other,attempt,lesson,language]=Array.from({length:5},()=>randomUUID());
    await pool.query('INSERT INTO auth.users(id) VALUES($1),($2)',[user,other]);
    await pool.query("INSERT INTO users.profiles VALUES($1,'Private real name','private@example.com')",[user]);
    await pool.query("INSERT INTO auth.sessions VALUES($1,$2,'private-token')",[randomUUID(),user]);
    await pool.query("INSERT INTO lingua.languages VALUES($1,'French')",[language]);await pool.query("INSERT INTO lingua.lessons VALUES($1,$2,'At the café')",[lesson,language]);
    await pool.query("INSERT INTO lingua.attempts VALUES($1,$2,$3,'COMPLETED',2,3,clock_timestamp(),'[]')",[attempt,user,lesson]);
    await pool.query("INSERT INTO lingua.attempt_answers VALUES($1,'secret correct answer')",[attempt]);
    await pool.query("INSERT INTO users.support_marker VALUES($1,'OPEN')",[randomUUID()]);
  });
  test('owner explicitly creates a server-scored 30-day share without exposing identity, answers or attempt IDs',async()=>{
    const response=await manage();expect(response.status).toBe(201);expect(response.headers['cache-control']).toBe('private, no-store');
    const {share,created}=response.body.data;expect(created).toBe(true);expect(share.score).toEqual({correctCount:2,questionCount:3,percentage:66.67});
    expect(share.url).toMatch(/^https:\/\/apitest\.artictern\.com\/api\/v1\/lingua\/score-shares\/[A-Za-z0-9_-]{43}$/);
    expect(share.cardUrl).toBe(share.url+'/card.png');expect(share.card).toEqual({width:1200,height:630,mimeType:'image/png',fileName:'artictern-local-lingo-score.png'});
    expect(share.text).toContain(share.url);expect(share.text).toContain('2/3 (66.67%)');expect(Date.parse(share.expiresAt)-Date.now()).toBeGreaterThan(29*86400000);
    expect(JSON.stringify(response.body)).not.toMatch(new RegExp([user,attempt,'Private real name','private@example.com','secret correct answer','private-token'].join('|')));
    const audit=(await pool.query('SELECT * FROM lingua.score_share_audit')).rows;expect(audit[0]).toMatchObject({actor_user_id:user,attempt_id:attempt,action:'CREATE',outcome:'SUCCESS'});
    expect(JSON.stringify(audit)).not.toContain(new URL(share.url).pathname.split('/').at(-1));
  });
  test('parallel and later retries reuse the same live link without extending expiry or changing score',async()=>{
    const results=await Promise.all([manage(),manage()]);expect(results.map(r=>r.status).sort()).toEqual([200,201]);
    expect(results[0].body.data.share).toEqual(results[1].body.data.share);const retry=await manage();expect(retry.status).toBe(200);
    expect(retry.body.data.share).toEqual(results[0].body.data.share);expect((await pool.query('SELECT * FROM lingua.score_shares')).rows).toHaveLength(1);
  });
  test('foreign and missing attempts are identical 404s; incomplete attempts cannot be published or completed by sharing',async()=>{
    expect((await manage('post',attempt,other)).body.code).toBe('LINGUA_SHARE.NOT_FOUND');expect((await manage('post',randomUUID())).status).toBe(404);
    await pool.query("UPDATE lingua.attempts SET status='IN_PROGRESS',correct_count=NULL,question_count=NULL,completed_at=NULL");
    expect((await manage()).status).toBe(422);expect((await pool.query('SELECT * FROM lingua.score_shares')).rows).toEqual([]);
    expect((await pool.query('SELECT status FROM lingua.attempts')).rows[0].status).toBe('IN_PROGRESS');
  });
  test('public HTML provides escaped Open Graph metadata and PNG card is a real 1200x630 image without login',async()=>{
    await pool.query("UPDATE lingua.lessons SET title='<script>alert(1)</script> & café'");
    const share=(await manage()).body.data.share,response=await request(app).get(path(share));expect(response.status).toBe(200);
    expect(response.headers['content-type']).toMatch(/text\/html/);expect(response.text).toContain('property="og:image"');expect(response.text).toContain(share.cardUrl);
    expect(response.text).toContain('&lt;script&gt;');expect(response.text).not.toContain('<script>');expect(response.headers['content-security-policy']).toContain("default-src 'none'");
    expect(response.headers['x-robots-tag']).toContain('noindex');expect(response.headers['referrer-policy']).toBe('no-referrer');
    expect(response.text).not.toMatch(new RegExp([user,attempt,'private@example.com','Private real name','secret correct answer'].join('|')));
    const card=await request(app).get(path(share)+'/card.png');expect(card.status).toBe(200);expect(card.headers['content-type']).toMatch(/image\/png/);
    expect(card.headers['cache-control']).toBe('private, no-store');const metadata=await sharp(card.body).metadata();expect(metadata).toMatchObject({format:'png',width:1200,height:630});
  });
  test('score snapshots do not change if lesson titles or stored attempt values change later',async()=>{
    const first=(await manage()).body.data.share;await pool.query("UPDATE lingua.lessons SET title='Changed lesson'");await pool.query('UPDATE lingua.attempts SET correct_count=3');
    expect((await manage()).body.data.share).toEqual(first);expect((await request(app).get(path(first))).text).toContain('66.67%');
  });
  test('owner revocation is idempotent and invalidates page/card; recreation rotates the token, never resurrecting old URLs',async()=>{
    const first=(await manage()).body.data.share;expect((await manage('delete',attempt,other)).status).toBe(404);
    expect((await manage('delete')).body.data.revoked).toBe(true);expect((await manage('delete')).body.data.revoked).toBe(false);
    expect((await request(app).get(path(first))).status).toBe(404);expect((await request(app).get(path(first)+'/card.png')).status).toBe(404);
    const next=(await manage()).body.data.share;expect(next.url).not.toBe(first.url);expect((await request(app).get(path(next))).status).toBe(200);expect((await request(app).get(path(first))).status).toBe(404);
  });
  test('expired, unknown, deleted-attempt and restricted/inactive-owner shares return the same public 404',async()=>{
    const first=(await manage()).body.data.share;
    expect((await request(app).get('/api/v1/lingua/score-shares/'+'a'.repeat(43))).status).toBe(404);
    await pool.query("UPDATE lingua.score_shares SET created_at=clock_timestamp()-interval '40 days',expires_at=clock_timestamp()-interval '10 days'");
    expect((await request(app).get(path(first))).status).toBe(404);const next=(await manage()).body.data.share;expect(next.url).not.toBe(first.url);
    await pool.query('INSERT INTO users.account_moderation_restrictions VALUES($1,NULL)',[user]);expect((await request(app).get(path(next))).status).toBe(404);expect((await manage()).status).toBe(403);
    await pool.query('DELETE FROM users.account_moderation_restrictions');await pool.query("UPDATE auth.users SET status='INACTIVE' WHERE id=$1",[user]);expect((await request(app).get(path(next))).status).toBe(404);
    await pool.query("UPDATE auth.users SET status='ACTIVE' WHERE id=$1",[user]);await pool.query('DELETE FROM lingua.attempts WHERE id=$1',[attempt]);expect((await request(app).get(path(next))).status).toBe(404);
  });
  test('creation rate is serialized per owner and does not count live-link reuse',async()=>{
    const live=(await manage()).body.data.share;
    for(let i=0;i<19;i++)await pool.query("INSERT INTO lingua.score_share_audit(actor_user_id,attempt_id,action,outcome) VALUES($1,$2,'CREATE','SUCCESS')",[user,attempt]);
    expect((await manage()).status).toBe(200);expect((await manage('delete')).status).toBe(200);expect((await manage()).status).toBe(429);expect((await request(app).get(path(live))).status).toBe(404);
  });
  test.each(['CREATE','REUSE','REVOKE'])('%s audit failure rolls back publication/revocation and never returns a share',async action=>{
    if(action!=='CREATE')await manage();const before=(await pool.query('SELECT * FROM lingua.score_shares')).rows;failAudit=true;
    const result=await manage(action==='REVOKE'?'delete':'post');expect(result.status).toBe(500);expect(JSON.stringify(result.body)).not.toContain('private audit failed');expect(result.body.data).toBeUndefined();
    expect((await pool.query('SELECT * FROM lingua.score_shares')).rows).toEqual(before);
  });
  test('sharing and viewing never change attempts/answers/progress, sessions, profiles, support or chat',async()=>{
    const tables=['auth.users','auth.sessions','users.profiles','lingua.attempts','lingua.attempt_answers','users.support_marker'];
    const snapshot=()=>Promise.all(tables.map(async table=>(await pool.query(`SELECT * FROM ${table} ORDER BY 1`)).rows));const before=await snapshot();
    const share=(await manage()).body.data.share;await request(app).get(path(share));await request(app).get(path(share)+'/card.png');await manage('delete');await pool.query(migration);expect(await snapshot()).toEqual(before);
  });
  test('auth is required to publish/revoke; fabricated scores, user overrides, query fields and malformed IDs are rejected',async()=>{
    for(const method of ['post','delete'])expect((await request(app)[method](`/api/v1/lingua/attempts/${attempt}/share`)).status).toBe(401);
    for(const body of [{score:100},{correctCount:3},{userId:other},{conversationId:randomUUID()},{expiresAt:'2030-01-01'}])expect((await manage('post',attempt,user,body)).status).toBe(400);
    expect((await manage('post','invalid')).status).toBe(400);
    expect((await request(app).get('/api/v1/lingua/score-shares/bad')).status).toBe(400);
    expect((await request(app).get('/api/v1/lingua/score-shares/'+'a'.repeat(43)+'?userId='+user)).status).toBe(400);
    for(const method of ['patch','put'])expect((await manage(method)).status).toBe(404);
  });
  test('invalid public origin fails closed before publication; configured origin never trusts request Host',async()=>{
    process.env.LINGUA_SCORE_SHARE_ORIGIN='http://unsafe.example';expect((await manage()).status).toBe(503);expect((await pool.query('SELECT * FROM lingua.score_shares')).rows).toEqual([]);
    process.env.LINGUA_SCORE_SHARE_ORIGIN='https://apitest.artictern.com';
    const r=await manage().set('Host','attacker.example');expect(r.body.data.share.url).toMatch(/^https:\/\/apitest.artictern.com\//);
  });
});
