import {jest} from '@jest/globals';
import pg from 'pg';
import express from 'express';
import request from 'supertest';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {userInfo} from 'node:os';
import {randomUUID,generateKeyPairSync} from 'node:crypto';
import jwt from 'jsonwebtoken';
let directory,pool,user,admin,other;
const database={query:(...args)=>pool.query(...args),transaction:async callback=>{
  const client=await pool.connect();try{await client.query('BEGIN');const data=await callback(client);await client.query('COMMIT');return data;}
  catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
}};
jest.unstable_mockModule('../../../src/database/database-manager.js',()=>({default:database}));
jest.unstable_mockModule('../../../src/middleware/auth.middleware.js',()=>({default:{authenticate:(req,res,next)=>{
  const token=req.headers.authorization?.replace(/^Bearer /,'');if(!token)return res.sendStatus(401);req.user={id:token};next();
}}}));
const {appRouter,createAdminRouter}=await import('../../../src/modules/users/account-deletion/account-deletion.routes.js');
const {default:repository}=await import('../../../src/modules/users/account-deletion/account-deletion.repository.js');
const {authenticateAccountDeletionDashboard}=await import('../../../src/modules/users/account-deletion/dashboard-auth.js');
const {requestDigest}=await import('../../../src/modules/users/visit-review/dashboard-auth.js');
const {default:errors}=await import('../../../src/middleware/error.middleware.js');
const bridgePath='/api/v1/integrations/dashboard/account-deletion-requests';
const app=express();app.use(express.json());app.use('/requests',appRouter);app.use('/admin',createAdminRouter());
app.use(bridgePath,createAdminRouter(authenticateAccountDeletionDashboard));app.use(errors);
const api=(method,path,body,actor)=>{const call=request(app)[method](path);if(actor)call.set('Authorization',`Bearer ${actor}`);return body===undefined?call:call.send(body);};
const body={reasonCode:'PRIVACY_CONCERNS',message:'Please review my account deletion request.'};
const migration=readFileSync(new URL('../../../src/database/migrations/101_account_deletion_requests.sql',import.meta.url),'utf8');
const original=process.env.ACCOUNT_DELETION_ADMIN_USER_IDS;
const bridgeKeys=['ACCOUNT_DELETION_DASHBOARD_PUBLIC_KEY','ACCOUNT_DELETION_DASHBOARD_ISSUER'];
const bridgeOriginal=bridgeKeys.map(key=>process.env[key]);
const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
(process.env.RUN_ACCOUNT_DELETION_DB_TESTS==='1'?describe:describe.skip)('account deletion requests on isolated PostgreSQL',()=>{
  beforeAll(async()=>{
    directory=mkdtempSync('/tmp/artictern-account-deletion-');
    execFileSync('initdb',['-D',`${directory}/data`,'--auth=trust','--no-locale','--encoding=UTF8'],{stdio:'pipe'});
    execFileSync('pg_ctl',['-D',`${directory}/data`,'-l',`${directory}/pg.log`,'-o',`-k ${directory} -h ''`,'-w','start'],{stdio:'pipe'});
    pool=new pg.Pool({host:directory,user:userInfo().username,database:'postgres'});
    await pool.query(`CREATE SCHEMA auth;CREATE SCHEMA users;
      CREATE TABLE auth.users(id uuid PRIMARY KEY,status text);
      CREATE TABLE users.profiles(user_id uuid PRIMARY KEY,username text,display_name text,deleted_at timestamptz);
      CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid,revoked_at timestamptz);
      CREATE TABLE auth.identities(id uuid PRIMARY KEY,user_id uuid,provider_identifier text);
      CREATE TABLE users.content(id uuid PRIMARY KEY,user_id uuid,body text);`);
    await pool.query(migration);
  },30000);
  afterAll(async()=>{
    if(original===undefined)delete process.env.ACCOUNT_DELETION_ADMIN_USER_IDS;else process.env.ACCOUNT_DELETION_ADMIN_USER_IDS=original;
    bridgeKeys.forEach((key,i)=>{if(bridgeOriginal[i]===undefined)delete process.env[key];else process.env[key]=bridgeOriginal[i];});
    await pool?.end();if(directory){try{execFileSync('pg_ctl',['-D',`${directory}/data`,'-m','fast','-w','stop'],{stdio:'pipe'});}finally{rmSync(directory,{recursive:true,force:true});}}
  });
  beforeEach(async()=>{
    await pool.query('TRUNCATE auth.users,users.profiles,auth.sessions,auth.identities,users.content CASCADE');
    [user,admin,other]=[randomUUID(),randomUUID(),randomUUID()];
    for(const id of [user,admin,other]){
      await pool.query("INSERT INTO auth.users VALUES($1,'ACTIVE')",[id]);
      await pool.query('INSERT INTO users.profiles(user_id,username,display_name) VALUES($1,$2,$2)',[id,id]);
    }
    process.env.ACCOUNT_DELETION_ADMIN_USER_IDS=admin;
    process.env.ACCOUNT_DELETION_DASHBOARD_PUBLIC_KEY=publicKey.export({type:'spki',format:'pem'});
    process.env.ACCOUNT_DELETION_DASHBOARD_ISSUER='account-uat';
  });
  const create=async(actor=user)=>(await api('post','/requests',body,actor)).body.data.request;
  test('app submission returns 201 pending with reason/message and no account deletion',async()=>{
    const response=await api('post','/requests',body,user);
    expect(response.status).toBe(201);
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.body.data.request).toMatchObject({userId:user,status:'PENDING',...body,accountDeleted:false,review:null});
  });
  test.each([{...body,userId:'spoofed'},{...body,status:'APPROVED'},{...body,reasonCode:'UNKNOWN'},
    {...body,message:''},{...body,message:'x'.repeat(2001)}])('invalid app body rejected: %j',async input=>{
    expect((await api('post','/requests',input,user)).status).toBe(400);
    expect((await pool.query('SELECT count(*)::int AS count FROM users.account_deletion_requests')).rows[0].count).toBe(0);
  });
  test('only one pending request is created including concurrent duplicates',async()=>{
    const results=await Promise.all([api('post','/requests',body,user),api('post','/requests',body,user)]);
    expect(results.map(r=>r.status).sort()).toEqual([201,409]);
    const pending=results.find(r=>r.status===201).body.data.request;
    expect(results.find(r=>r.status===409).body.details.requestId).toBe(pending.id);
  });
  test('own history is isolated and cannot be filtered to another user',async()=>{
    await create(user);await create(other);
    const result=await api('get','/requests',undefined,user);
    expect(result.body.data.requests).toHaveLength(1);expect(result.body.data.requests[0].userId).toBe(user);
    expect((await api('get',`/requests?userId=${other}`,undefined,user)).status).toBe(400);
  });
  test('all app/admin routes require auth and review allowlist fails closed',async()=>{
    expect((await api('post','/requests',body)).status).toBe(401);
    expect((await api('get','/requests')).status).toBe(401);
    expect((await api('get','/admin')).status).toBe(401);
    expect((await api('get','/admin',undefined,user)).status).toBe(403);
    delete process.env.ACCOUNT_DELETION_ADMIN_USER_IDS;
    expect((await api('get','/admin',undefined,admin)).status).toBe(403);
  });
  test.each(['approve','reject'])('%s records audit but never deletes, disables or logs out any account',async action=>{
    await pool.query('INSERT INTO auth.sessions VALUES($1,$2,NULL)',[randomUUID(),user]);
    await pool.query("INSERT INTO auth.identities VALUES($1,$2,'phone')",[randomUUID(),user]);
    await pool.query("INSERT INTO users.content VALUES($1,$2,'protected')",[randomUUID(),user]);
    const snapshot=async()=>Promise.all(['auth.users','users.profiles','auth.sessions','auth.identities','users.content'].map(async table=>(await pool.query(`SELECT * FROM ${table} ORDER BY 1`)).rows));
    const before=await snapshot(),pending=await create();
    const result=await api('post',`/admin/${pending.id}/${action}`,{message:'Reviewed manually.'},admin);
    expect(result.status).toBe(200);expect(result.body.data).toMatchObject({updated:true,request:{status:action==='approve'?'APPROVED':'REJECTED',accountDeleted:false,review:{reviewerId:admin,message:'Reviewed manually.'}}});
    expect(await snapshot()).toEqual(before);
    const own=(await api('get','/requests',undefined,user)).body.data.requests[0];
    expect(own.review).toHaveProperty('reviewedAt');expect(own.review).not.toHaveProperty('reviewerId');
    expect((await api('get','/admin',undefined,admin)).body.data.requests).toEqual([]);
    expect((await api('get',`/admin?status=${own.status}`,undefined,admin)).body.data.requests).toHaveLength(1);
  });
  test('identical review retries are idempotent, changed decisions or review messages conflict',async()=>{
    const pending=await create();
    expect((await api('post',`/admin/${pending.id}/approve`,{message:'Accepted'},admin)).status).toBe(200);
    const repeat=await api('post',`/admin/${pending.id}/approve`,{message:'Accepted'},admin);
    expect(repeat.body.data.updated).toBe(false);
    expect((await api('post',`/admin/${pending.id}/reject`,{message:'Rejected'},admin)).status).toBe(409);
    expect((await api('post',`/admin/${pending.id}/approve`,{message:'Changed'},admin)).status).toBe(409);
  });
  test('concurrent opposing decisions produce one decision and one conflict',async()=>{
    const pending=await create();
    const result=await Promise.all(['approve','reject'].map(action=>api('post',`/admin/${pending.id}/${action}`,{message:'Reviewed'},admin)));
    expect(result.map(r=>r.status).sort()).toEqual([200,409]);
  });
  test('self-review, outsider review, invalid ID, and missing review message fail',async()=>{
    const own=await create(admin),pending=await create();
    expect((await api('post',`/admin/${own.id}/approve`,{message:'Own'},admin)).status).toBe(403);
    expect((await api('post',`/admin/${pending.id}/approve`,{message:'Spoof'},other)).status).toBe(403);
    expect((await api('post',`/admin/${pending.id}/approve`,{},admin)).status).toBe(400);
    expect((await api('post','/admin/bad/approve',{message:'Review'},admin)).status).toBe(400);
    expect((await api('post',`/admin/${randomUUID()}/approve`,{message:'Review'},admin)).status).toBe(404);
  });
  test('stable cursor pagination preserves microseconds and status tabs',async()=>{
    for(const actor of [user,admin,other])await create(actor);
    await pool.query("UPDATE users.account_deletion_requests SET created_at='2026-12-14 10:00:00.123456+00'");
    const first=(await api('get','/admin?limit=2',undefined,admin)).body.data;
    const second=(await api('get','/admin?limit=2&cursor='+encodeURIComponent(first.pagination.nextCursor),undefined,admin)).body.data;
    expect(first.pagination.hasMore).toBe(true);expect(second.pagination).toEqual({hasMore:false,nextCursor:null});
    expect(new Set([...first.requests,...second.requests].map(r=>r.id)).size).toBe(3);
    expect((await api('get','/admin?cursor=invalid',undefined,admin)).status).toBe(400);
    expect((await api('get','/admin?limit=51',undefined,admin)).status).toBe(400);
  });
  test('new requests after resolution are allowed, capped at three per 24 hours',async()=>{
    for(let i=0;i<3;i++){
      const pending=await create();await api('post',`/admin/${pending.id}/reject`,{message:'Reviewed'},admin);
    }
    expect((await api('post','/requests',body,user)).status).toBe(429);
  });
  test('dashboard reviewer identity is committed with the decision and migration is repeatable',async()=>{
    const pending=await create();
    const result=await repository.review({id:pending.id,reviewerId:admin,decision:'APPROVED',message:'Reviewed',dashboardReviewer:{issuer:'account-uat',userId:'1'}});
    expect(result.request.review).toMatchObject({dashboardIssuer:'account-uat',dashboardUserId:'1',reviewerId:admin});
    await pool.query(migration);
    expect((await pool.query('SELECT status FROM users.account_deletion_requests WHERE id=$1',[pending.id])).rows[0].status).toBe('APPROVED');
  });
  test('transaction failure rolls back review decision and audit together',async()=>{
    const pending=await create();
    await pool.query(`CREATE FUNCTION users.fail_review() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit unavailable'; END $$;
      CREATE TRIGGER fail_review BEFORE UPDATE ON users.account_deletion_requests FOR EACH ROW EXECUTE FUNCTION users.fail_review();`);
    try{
      await expect(repository.review({id:pending.id,reviewerId:admin,decision:'APPROVED',message:'Reviewed'})).rejects.toThrow();
      expect((await pool.query('SELECT status,reviewed_by FROM users.account_deletion_requests WHERE id=$1',[pending.id])).rows[0]).toEqual({status:'PENDING',reviewed_by:null});
    }finally{await pool.query('DROP TRIGGER fail_review ON users.account_deletion_requests;DROP FUNCTION users.fail_review()');}
  });
  test('signed dashboard list/approval requires active mapping and commits external audit without disabling user',async()=>{
    const pending=await create();
    await pool.query("INSERT INTO users.account_deletion_dashboard_reviewers(issuer,dashboard_user_id,backend_user_id) VALUES('account-uat','1',$1)",[admin]);
    const signed=(method,url,body)=>jwt.sign({type:'account-deletion-service',role:'admin',scope:'account-deletion:read account-deletion:review',
      requestHash:requestDigest({method,originalUrl:url,body})},privateKey,{algorithm:'RS256',issuer:'account-uat',audience:'artictern-account-deletion',subject:'1',expiresIn:60,jwtid:randomUUID()});
    const url=bridgePath+'?status=PENDING&limit=20';
    expect((await api('get',url,undefined,signed('GET',url))).body.data.requests).toHaveLength(1);
    const reviewUrl=bridgePath+'/'+pending.id+'/approve',reviewBody={message:'Manual follow-up'};
    const response=await api('post',reviewUrl,reviewBody,signed('POST',reviewUrl,reviewBody));
    expect(response.status).toBe(200);
    expect(response.body.data.request.review).toMatchObject({reviewerId:admin,dashboardIssuer:'account-uat',dashboardUserId:'1'});
    expect((await pool.query('SELECT status FROM auth.users WHERE id=$1',[user])).rows[0].status).toBe('ACTIVE');
    await pool.query('UPDATE users.account_deletion_dashboard_reviewers SET is_active=false');
    expect((await api('get',url,undefined,signed('GET',url))).status).toBe(403);
    expect((await api('get',url,undefined,user)).status).toBe(401);
  });
});
