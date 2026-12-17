import {jest} from '@jest/globals';
import pg from 'pg';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import {generateKeyPairSync,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {userInfo} from 'node:os';
let pool,directory,denyAudit=false,reviewer,target,other,post,itinerary;
const database={query:(...args)=>pool.query(...args),transaction:async fn=>{
  const client=await pool.connect();
  try{await client.query('BEGIN');const value=await fn({query:(sql,args)=>{
    if(denyAudit&&sql.includes('INSERT INTO users.dashboard_app_user_access_audit'))throw Error('audit unavailable');
    return client.query(sql,args);
  }});await client.query('COMMIT');return value;}catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
}};
jest.unstable_mockModule('../../../src/database/database-manager.js',()=>({default:database}));
const {default:router}=await import('../../../src/modules/users/dashboard-app-users/routes.js');
const {default:errors}=await import('../../../src/middleware/error.middleware.js');
const {requestDigest}=await import('../../../src/modules/users/visit-review/dashboard-auth.js');
const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const saved={...process.env};
const prefix='/api/v1/integrations/dashboard/app-users';
const token=(path,claims={},options={})=>jwt.sign({type:'app-users-service',role:'admin',scope:'app-users:read',
  requestHash:requestDigest({method:'GET',originalUrl:path}),...claims},privateKey,
  {algorithm:'RS256',issuer:'test-dashboard',audience:'artictern-app-users',subject:'1',...(claims.exp?{}:{expiresIn:60}),jwtid:randomUUID(),...options});
const app=express();app.use(express.json());app.use(prefix,router);app.use(errors);
const get=(suffix='',claims={},options={})=>{const path=prefix+suffix,signed=token(path,claims,options);return request(app).get(path).set('Authorization',`Bearer ${signed}`);};
const migration=readFileSync(new URL('../../../src/database/migrations/103_dashboard_app_users.sql',import.meta.url),'utf8');
const all=['users:read','users:contacts:read','users:posts:read','users:itineraries:read'];
(process.env.RUN_DASHBOARD_USERS_DB_TESTS==='1'?describe:describe.skip)('dashboard app users read-only integration',()=>{
  beforeAll(async()=>{
    directory=mkdtempSync('/tmp/artictern-dashboard-users-');
    execFileSync('initdb',['-D',`${directory}/data`,'--auth=trust','--no-locale','--encoding=UTF8'],{stdio:'pipe'});
    execFileSync('pg_ctl',['-D',`${directory}/data`,'-l',`${directory}/pg.log`,'-o',`-k ${directory} -h ''`,'-w','start'],{stdio:'pipe'});
    pool=new pg.Pool({host:directory,user:userInfo().username,database:'postgres'});
    await pool.query(`CREATE SCHEMA auth;CREATE SCHEMA users;CREATE SCHEMA explore;CREATE SCHEMA itinerary;CREATE SCHEMA media;
      CREATE TABLE auth.users(id uuid PRIMARY KEY,status text,created_at timestamp DEFAULT '2026-12-01 12:00:00.123456',updated_at timestamp DEFAULT now());
      CREATE TABLE users.profiles(user_id uuid PRIMARY KEY,username text,display_name text,is_private boolean DEFAULT true,is_verified boolean DEFAULT false,
        profile_photo_asset_id uuid,deleted_at timestamp,bio text,city_id uuid,country_id uuid,email text,phone text,email_verified_at timestamp,phone_verified_at timestamp);
      CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid,refresh_token_hash text);
      CREATE TABLE auth.identities(id uuid PRIMARY KEY,user_id uuid,provider_identifier text);
      CREATE TABLE explore.posts(id uuid PRIMARY KEY,user_id uuid,caption text,post_type text,visibility text,place_id uuid,city_id uuid,
        created_at timestamp DEFAULT '2026-12-01 12:00:00.123456',updated_at timestamp DEFAULT now(),deleted_at timestamp);
      CREATE TABLE explore.post_likes(id uuid PRIMARY KEY,post_id uuid);
      CREATE TABLE media.assets(id uuid PRIMARY KEY,mime_type text,is_public boolean,deleted_at timestamp,storage_key text);
      CREATE TABLE explore.post_assets(post_id uuid,asset_id uuid,display_order int);
      CREATE TABLE itinerary.itineraries(id uuid PRIMARY KEY,created_by uuid,title text,duration_days int,visibility text,trip_status text,ai_generated boolean,
        created_at timestamp DEFAULT '2026-12-01 12:00:00.123456',updated_at timestamp DEFAULT now(),deleted_at timestamp,itinerary_json jsonb);
      CREATE TABLE itinerary.visited_city_drafts(id uuid PRIMARY KEY,user_id uuid,city_id uuid,title text,attractions jsonb,itinerary_id uuid,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());`);
    await pool.query(migration);
    process.env.APP_USERS_DASHBOARD_ISSUER='test-dashboard';process.env.APP_USERS_DASHBOARD_PUBLIC_KEY=publicKey.export({type:'spki',format:'pem'});
  },30000);
  afterAll(async()=>{process.env=saved;await pool?.end();if(directory){try{execFileSync('pg_ctl',['-D',`${directory}/data`,'-m','fast','-w','stop'],{stdio:'pipe'});}finally{rmSync(directory,{recursive:true,force:true});}}});
  beforeEach(async()=>{
    denyAudit=false;
    await pool.query('TRUNCATE auth.users,users.profiles,auth.sessions,auth.identities,explore.posts,explore.post_likes,explore.post_assets,media.assets,itinerary.itineraries,itinerary.visited_city_drafts,users.dashboard_app_user_access_audit CASCADE');
    [reviewer,target,other,post,itinerary]=Array.from({length:5},()=>randomUUID());
    for(const [id,name]of [[reviewer,'reviewer'],[target,'target_sparsh'],[other,'target_guri']]){
      await pool.query("INSERT INTO auth.users(id,status) VALUES($1,'ACTIVE')",[id]);
      await pool.query("INSERT INTO users.profiles(user_id,username,display_name,email,phone) VALUES($1,$2,$2,'private@example.test','+919876543210')",[id,name]);
    }
    await pool.query("INSERT INTO users.dashboard_app_user_reviewers(issuer,dashboard_user_id,backend_user_id,permissions) VALUES('test-dashboard','1',$1,$2)",[reviewer,all]);
    await pool.query("INSERT INTO auth.sessions VALUES($1,$2,'session-secret')",[randomUUID(),target]);
    await pool.query("INSERT INTO auth.identities VALUES($1,$2,'login-secret')",[randomUUID(),target]);
    await pool.query("INSERT INTO explore.posts(id,user_id,caption,post_type,visibility) VALUES($1,$2,'Private caption','POST','PRIVATE')",[post,target]);
    await pool.query("INSERT INTO explore.posts(id,user_id,caption,visibility,deleted_at) VALUES($1,$2,'deleted','PRIVATE',now()),($3,$4,'Other user','PUBLIC',NULL)",[randomUUID(),target,randomUUID(),other]);
    const asset=randomUUID();await pool.query("INSERT INTO media.assets VALUES($1,'image/png',false,NULL,'secret-storage')",[asset]);
    await pool.query('INSERT INTO explore.post_assets VALUES($1,$2,0)',[post,asset]);
    await pool.query("INSERT INTO itinerary.itineraries(id,created_by,title,trip_status,visibility,ai_generated,itinerary_json) VALUES($1,$2,'Trip','draft','private',true,'{\"vault\":\"secret\"}')",[itinerary,target]);
    await pool.query("INSERT INTO itinerary.visited_city_drafts(id,user_id,city_id,title,attractions) VALUES($1,$2,$3,'Draft','[{}]')",[randomUUID(),target,randomUUID()]);
  });
  test('list search, date/status filters, cursor pagination and stable timestamps',async()=>{
    const first=await get('?search=target&limit=1');expect(first.status).toBe(200);expect(first.body.data.users).toHaveLength(1);
    expect(first.body.data.pagination.hasMore).toBe(true);
    const cursor=encodeURIComponent(first.body.data.pagination.nextCursor);
    const second=await get(`?search=target&limit=1&cursor=${cursor}`);expect(second.status).toBe(200);expect(second.body.data.pagination.hasMore).toBe(false);
    expect(second.body.data.users[0].userId).not.toBe(first.body.data.users[0].userId);
    expect((await get(`?search=reviewer&limit=1&cursor=${cursor}`)).status).toBe(400);
    expect((await get('?search=target&status=SUSPENDED')).body.data.users).toEqual([]);
    expect((await get('?createdFrom=2027-01-01T00%3A00%3A00Z')).body.data.users).toEqual([]);
    expect((await get('?isVerified=true')).body.data.users).toEqual([]);
    expect((await get('?search=%25')).body.data.users).toEqual([]);
    expect(JSON.stringify(first.body)).not.toMatch(/private@example|session-secret|login-secret/);
  });
  test('overview contacts require explicit permission and successful access is audited',async()=>{
    const full=await get(`/${target}`);expect(full.status).toBe(200);expect(full.body.data.user.email).toBe('private@example.test');
    expect(full.body.data.user).toMatchObject({postsCount:1,itinerariesCount:1,visitedDraftsCount:1});
    await pool.query("UPDATE users.dashboard_app_user_reviewers SET permissions=ARRAY['users:read']");
    const limited=await get(`/${target}`);expect(limited.status).toBe(200);expect(limited.body.data.user).not.toHaveProperty('email');expect(limited.body.data.user).not.toHaveProperty('phone');
    const audit=(await pool.query('SELECT * FROM users.dashboard_app_user_access_audit ORDER BY created_at')).rows;
    expect(audit.map(x=>x.contacts_included)).toEqual([true,false]);expect(audit[0].target_user_id).toBe(target);
  });
  test('post list has explicit admin scope but no private media URL, storage or other-user data',async()=>{
    const response=await get(`/${target}/posts?limit=1`);expect(response.status).toBe(200);expect(response.body.data.posts[0]).toMatchObject({id:post,caption:'Private caption',visibility:'PRIVATE'});
    expect(response.body.data.posts[0].assets).toHaveLength(1);expect(JSON.stringify(response.body)).not.toMatch(/secret-storage|Other user|session-secret/);
    expect((await get(`/${target}/posts?includeDeleted=true`)).body.data.posts).toHaveLength(2);
    const after=(await get(`/${target}/posts?includeDeleted=true&limit=1`)).body.data.pagination.nextCursor;
    expect((await get(`/${target}/posts?includeDeleted=true&limit=1&cursor=${encodeURIComponent(after)}`)).body.data.posts).toHaveLength(1);
    expect((await get(`/${other}/posts?includeDeleted=true&limit=1&cursor=${encodeURIComponent(after)}`)).status).toBe(400);
  });
  test('itineraries include unfinished drafts once, paginate and never expose vault/raw JSON',async()=>{
    const response=await get(`/${target}/itineraries?limit=1`);expect(response.status).toBe(200);expect(response.body.data.pagination.hasMore).toBe(true);
    const next=await get(`/${target}/itineraries?limit=1&cursor=${encodeURIComponent(response.body.data.pagination.nextCursor)}`);
    expect(next.status).toBe(200);expect(next.body.data.pagination.hasMore).toBe(false);
    expect([response.body.data.itineraries[0].kind,next.body.data.itineraries[0].kind].sort()).toEqual(['ITINERARY','VISITED_CITY_DRAFT']);
    expect(JSON.stringify(next.body)).not.toMatch(/vault|itinerary_json/);
    await pool.query('UPDATE itinerary.visited_city_drafts SET itinerary_id=$1',[itinerary]);
    expect((await get(`/${target}/itineraries`)).body.data.itineraries).toHaveLength(1);
  });
  test('per-module permission revocation, inactive reviewer and missing mapping fail closed with denial audits',async()=>{
    await pool.query("UPDATE users.dashboard_app_user_reviewers SET permissions=ARRAY['users:read']");
    expect((await get(`/${target}/posts`)).status).toBe(403);expect((await get(`/${target}/itineraries`)).status).toBe(403);
    await pool.query('UPDATE users.dashboard_app_user_reviewers SET is_active=false');expect((await get()).status).toBe(403);
    await pool.query('UPDATE users.dashboard_app_user_reviewers SET is_active=true');await pool.query("UPDATE auth.users SET status='SUSPENDED' WHERE id=$1",[reviewer]);
    expect((await get()).status).toBe(403);
    await pool.query('DELETE FROM users.dashboard_app_user_reviewers');expect((await get()).status).toBe(403);
    expect((await pool.query("SELECT count(*)::int AS n FROM users.dashboard_app_user_access_audit WHERE outcome='DENIED'")).rows[0].n).toBe(5);
  });
  test('new mappings grant no permissions by default and contacts-only cannot read user records',async()=>{
    await pool.query('DELETE FROM users.dashboard_app_user_reviewers');
    await pool.query("INSERT INTO users.dashboard_app_user_reviewers(issuer,dashboard_user_id,backend_user_id) VALUES('test-dashboard','1',$1)",[reviewer]);
    expect((await get()).status).toBe(403);
    await pool.query("UPDATE users.dashboard_app_user_reviewers SET permissions=ARRAY['users:contacts:read']");
    expect((await get(`/${target}`)).status).toBe(403);
  });
  test('users without profiles and soft-deleted profiles remain explicitly visible to authorized staff',async()=>{
    await pool.query('DELETE FROM users.profiles WHERE user_id=$1',[other]);
    const absent=await get(`/${other}`);expect(absent.status).toBe(200);expect(absent.body.data.user.username).toBeNull();
    await pool.query('UPDATE users.profiles SET deleted_at=now() WHERE user_id=$1',[target]);
    await pool.query("UPDATE auth.users SET status='SUSPENDED' WHERE id=$1",[target]);
    const result=await get(`/${target}`);expect(result.status).toBe(200);expect(result.body.data.user.status).toBe('SUSPENDED');expect(result.body.data.user.profileDeletedAt).toBeTruthy();
  });
  test('missing users are audited, all business/session/identity rows unchanged, audit outage prevents data return',async()=>{
    const tables=['auth.users','users.profiles','auth.sessions','auth.identities','explore.posts','itinerary.itineraries','itinerary.visited_city_drafts'];
    const snap=()=>Promise.all(tables.map(async table=>(await pool.query(`SELECT * FROM ${table}`)).rows));const before=await snap();
    for(const suffix of ['',`/${target}`,`/${target}/posts`,`/${target}/itineraries`])expect((await get(suffix)).status).toBe(200);
    expect(await snap()).toEqual(before);expect((await get(`/${randomUUID()}`)).status).toBe(404);
    expect((await pool.query("SELECT * FROM users.dashboard_app_user_access_audit WHERE outcome='NOT_FOUND'")).rows).toHaveLength(1);
    denyAudit=true;const result=await get(`/${target}`);expect(result.status).toBe(500);expect(JSON.stringify(result.body)).not.toContain('private@example.test');
  });
  test('request-bound JWT rejects tampered path, wrong-purpose, expired and missing tokens',async()=>{
    expect((await request(app).get(prefix)).status).toBe(401);
    expect((await request(app).get(prefix+`/${target}`).set('Authorization',`Bearer ${token(prefix)}`)).status).toBe(401);
    for(const claims of [{type:'visit-review-service'},{scope:'users:read'},{role:'verifier'},{exp:Math.floor(Date.now()/1000)-60}])expect((await get('',claims)).status).toBe(401);
    for(const options of [{issuer:'other'},{audience:'artictern-visit-review'},{expiresIn:120}])expect((await get('',{},options)).status).toBe(401);
    const wrongKey=generateKeyPairSync('rsa',{modulusLength:2048}).privateKey;
    const forged=jwt.sign({type:'app-users-service'},wrongKey,{algorithm:'RS256'});
    expect((await request(app).get(prefix).set('Authorization',`Bearer ${forged}`)).status).toBe(401);
    const pem=process.env.APP_USERS_DASHBOARD_PUBLIC_KEY;delete process.env.APP_USERS_DASHBOARD_PUBLIC_KEY;
    try{expect((await get()).status).toBe(503);}finally{process.env.APP_USERS_DASHBOARD_PUBLIC_KEY=pem;}
  });
  test('invalid inputs, mutation methods and arbitrary SQL/filter fields cannot access records',async()=>{
    for(const suffix of ['/not-uuid','?limit=51','?cursor=bad','?email=secret','?createdFrom=bad',`/${target}/posts?includeDeleted=1`])expect((await get(suffix)).status).toBe(400);
    expect((await request(app).post(prefix+`/${target}`).set('Authorization',`Bearer ${token(prefix+`/${target}`)}`).send({status:'DELETED'})).status).toBe(401);
    await pool.query(migration);expect((await get()).status).toBe(200);
  });
});
