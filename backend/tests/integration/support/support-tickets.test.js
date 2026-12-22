import {jest} from '@jest/globals';
import pg from 'pg';
import express from 'express';
import request from 'supertest';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {userInfo} from 'node:os';
let pool,directory,user,other,failAudit=false;
const database={query:(...args)=>pool.query(...args),transaction:async callback=>{
  const client=await pool.connect();try{
    await client.query('BEGIN');const value=await callback({query:(sql,args)=>{
      if(failAudit&&sql.includes('INSERT INTO support.access_audit'))throw Error('private audit unavailable');return client.query(sql,args);
    }});await client.query('COMMIT');return value;
  }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
}};
jest.unstable_mockModule('../../../src/database/database-manager.js',()=>({default:database}));
jest.unstable_mockModule('../../../src/middleware/auth.middleware.js',()=>({default:{authenticate:(req,res,next)=>{
  if(req.headers.authorization!=='Bearer app-test'||!req.headers['x-test-user'])return res.sendStatus(401);
  req.user={id:req.headers['x-test-user']};next();
}}}));
const {default:router}=await import('../../../src/modules/support/support.routes.js');
const {default:errors}=await import('../../../src/middleware/error.middleware.js');
const app=express();app.use(express.json());app.use('/api/v1/support/tickets',router);app.use(errors);
const body=extra=>({subject:' Itinerary error ',message:' Private support text ',clientRequestId:randomUUID(),...extra});
const call=(method,suffix='',input,actor=user)=>{
  const value=request(app)[method]('/api/v1/support/tickets'+suffix).set('Authorization','Bearer app-test').set('x-test-user',actor);
  return input===undefined?value:value.send(input);
};
const create=(input=body(),actor=user)=>call('post','',input,actor);
const reply=(id,input={message:'Additional detail',clientRequestId:randomUUID()},actor=user)=>call('post',`/${id}/replies`,input,actor);
const migration=readFileSync(new URL('../../../src/database/migrations/107_app_support_tickets.sql',import.meta.url),'utf8');
(process.env.RUN_SUPPORT_DB_TESTS==='1'?describe:describe.skip)('app-only support tickets on isolated PostgreSQL',()=>{
  beforeAll(async()=>{
    directory=mkdtempSync('/tmp/artictern-support-');execFileSync('initdb',['-D',directory+'/data','--auth=trust','--no-locale','--encoding=UTF8'],{stdio:'pipe'});
    execFileSync('pg_ctl',['-D',directory+'/data','-l',directory+'/pg.log','-o',`-k ${directory} -h ''`,'-w','start'],{stdio:'pipe'});
    pool=new pg.Pool({host:directory,user:userInfo().username,database:'postgres'});
    await pool.query(`CREATE SCHEMA auth;CREATE SCHEMA users;
      CREATE TABLE auth.users(id uuid PRIMARY KEY,status text DEFAULT 'ACTIVE');
      CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid,secret text);
      CREATE TABLE users.profiles(user_id uuid PRIMARY KEY,username text,email text);
      CREATE TABLE users.account_moderation_restrictions(user_id uuid PRIMARY KEY,expires_at timestamptz);
      CREATE TABLE users.unrelated_marker(id uuid PRIMARY KEY,status text);`);
    await pool.query(migration);
  },30000);
  afterAll(async()=>{await pool?.end();if(directory){try{execFileSync('pg_ctl',['-D',directory+'/data','-m','fast','-w','stop'],{stdio:'pipe'});}finally{rmSync(directory,{recursive:true,force:true});}}});
  beforeEach(async()=>{
    failAudit=false;await pool.query('TRUNCATE auth.users,auth.sessions,users.profiles,users.account_moderation_restrictions,users.unrelated_marker,support.tickets,support.access_audit CASCADE');
    [user,other]=[randomUUID(),randomUUID()];
    for(const id of [user,other]){
      await pool.query('INSERT INTO auth.users(id) VALUES($1)',[id]);
      await pool.query("INSERT INTO auth.sessions VALUES($1,$2,'private-refresh-token')",[randomUUID(),id]);
      await pool.query("INSERT INTO users.profiles VALUES($1,'username','private@example.com')",[id]);
    }
    await pool.query("INSERT INTO users.unrelated_marker VALUES($1,'PENDING')",[randomUUID()]);
  });
  test('creation stores a trimmed owner-bound ticket and initial message atomically with metadata-only audit',async()=>{
    const result=await create();expect(result.status).toBe(201);expect(result.headers['cache-control']).toBe('private, no-store');
    expect(result.body.data).toMatchObject({created:true,ticket:{subject:'Itinerary error',category:'GENERAL',status:'OPEN',messageCount:1},message:{senderType:'USER',message:'Private support text'}});
    const id=result.body.data.ticket.id;expect(result.body.data.message.ticketId).toBe(id);
    const stored=(await pool.query('SELECT * FROM support.tickets')).rows[0];expect(stored.user_id).toBe(user);
    const audits=(await pool.query('SELECT * FROM support.access_audit')).rows;expect(audits).toHaveLength(1);expect(audits[0]).toMatchObject({actor_user_id:user,ticket_id:id,action:'CREATE',outcome:'SUCCESS',result_count:1});
    expect(JSON.stringify(audits)).not.toMatch(/Itinerary error|Private support text|private@example.com|private-refresh-token/);
    expect(JSON.stringify(result.body)).not.toMatch(/request_hash|client_request_id|sender_user_id|actor_user_id|private@example.com|private-refresh-token/);
  });
  test('identical create retries are safe, changed content conflicts and the key is isolated per owner',async()=>{
    const input=body(),first=await create(input),retry=await create({...input,category:'GENERAL'});
    expect(retry.status).toBe(200);expect(retry.body.data.created).toBe(false);expect(retry.body.data.ticket.id).toBe(first.body.data.ticket.id);
    expect((await create({...input,message:'Different'})).status).toBe(409);
    expect((await create(input,other)).status).toBe(201);
    expect((await pool.query('SELECT * FROM support.tickets')).rows).toHaveLength(2);expect((await pool.query('SELECT * FROM support.messages')).rows).toHaveLength(2);
  });
  test('parallel duplicate create/reply requests commit exactly one ticket and one reply',async()=>{
    const input=body(),created=await Promise.all([create(input),create(input)]);expect(created.map(r=>r.status).sort()).toEqual([200,201]);
    expect(created[0].body.data.ticket.id).toBe(created[1].body.data.ticket.id);
    const id=created[0].body.data.ticket.id,replyInput={message:'Only once',clientRequestId:randomUUID()};
    const results=await Promise.all([reply(id,replyInput),reply(id,replyInput)]);expect(results.map(r=>r.status).sort()).toEqual([200,201]);
    expect((await pool.query('SELECT * FROM support.messages')).rows).toHaveLength(2);
  });
  test('list is owner-only, newest-first and status-filtered with stable pagination at equal microseconds',async()=>{
    const ids=[];for(let i=0;i<4;i++)ids.push((await create(body({subject:'Ticket '+i}))).body.data.ticket.id);
    const hidden=(await create(body({subject:'Other owner'}),other)).body.data.ticket.id;
    await pool.query("UPDATE support.tickets SET created_at='2026-12-01T12:00:00.123456Z'");
    const seen=[];let cursor;
    do{const response=await call('get','?limit=1'+(cursor?'&cursor='+encodeURIComponent(cursor):''));expect(response.status).toBe(200);
      seen.push(...response.body.data.tickets.map(t=>t.id));cursor=response.body.data.pagination.nextCursor;
    }while(cursor);
    expect(seen).toEqual([...ids].sort().reverse());expect(seen).not.toContain(hidden);
    await pool.query("UPDATE support.tickets SET status='CLOSED' WHERE id=$1",[ids[0]]);
    expect((await call('get','?status=CLOSED')).body.data.tickets.map(t=>t.id)).toEqual([ids[0]]);
    expect((await call('get','?status=RESOLVED')).body.data.tickets).toEqual([]);
  });
  test('detail and reply hide foreign tickets exactly like missing IDs and audit no thread data',async()=>{
    const id=(await create()).body.data.ticket.id,missing=randomUUID();
    for(const [suffix,method,input]of [[`/${id}`,'get',undefined],[`/${missing}`,'get',undefined],[`/${id}/replies`,'post',{message:'intrusion',clientRequestId:randomUUID()}],[`/${missing}/replies`,'post',{message:'intrusion',clientRequestId:randomUUID()}]]){
      const result=await call(method,suffix,input,other);expect(result.status).toBe(404);expect(result.body.code).toBe('SUPPORT.NOT_FOUND');expect(result.body.data).toBeUndefined();
    }
    expect((await pool.query("SELECT outcome FROM support.access_audit WHERE actor_user_id=$1",[other])).rows.map(r=>r.outcome)).toEqual(['NOT_FOUND','NOT_FOUND','NOT_FOUND','NOT_FOUND']);
    expect((await pool.query('SELECT count(*)::int AS n FROM support.messages')).rows[0].n).toBe(1);
  });
  test('detail pages initial and public staff/user replies oldest-first while internal notes and metadata stay hidden',async()=>{
    const id=(await create()).body.data.ticket.id;
    await reply(id);await reply(id,{message:'Next',clientRequestId:randomUUID()});
    await pool.query(`INSERT INTO support.messages(ticket_id,sender_type,message,is_internal,client_request_id,request_hash)
      VALUES($1,'STAFF','Public staff reply',false,$2,'staff'),($1,'STAFF','Internal secret note',true,$3,'internal')`,[id,randomUUID(),randomUUID()]);
    await pool.query("UPDATE support.messages SET created_at='2026-12-01T12:00:00.123456Z'");
    const messages=[];let cursor;
    do{const response=await call('get',`/${id}?limit=1`+(cursor?'&cursor='+encodeURIComponent(cursor):''));expect(response.status).toBe(200);
      expect(response.body.data.ticket.messageCount).toBe(4);expect(JSON.stringify(response.body)).not.toMatch(/Internal secret|sender_user_id|is_internal|request_hash/);
      messages.push(...response.body.data.messages);cursor=response.body.data.pagination.nextCursor;
    }while(cursor);
    expect(messages).toHaveLength(4);expect(messages.map(m=>m.id)).toEqual(messages.map(m=>m.id).sort());expect(messages.some(m=>m.senderType==='STAFF')).toBe(true);
    const latest='2026-12-02T12:00:00.000000Z';await pool.query('UPDATE support.messages SET created_at=$1 WHERE is_internal',[latest]);
    expect((await call('get')).body.data.tickets[0].lastMessageAt).toBe('2026-12-01T12:00:00.123Z');
  });
  test('list/detail cursors bind owner, operation, status, ticket and limit; malformed cursors fail before reading',async()=>{
    const id=(await create()).body.data.ticket.id;await create();await reply(id);
    const cursor=(await call('get','?limit=1')).body.data.pagination.nextCursor;
    for(const suffix of ['?limit=2','?limit=1&status=OPEN',`/${id}?limit=1`])expect((await call('get',suffix+'&cursor='+encodeURIComponent(cursor))).status).toBe(400);
    expect((await call('get','?limit=1&cursor='+encodeURIComponent(cursor),undefined,other)).status).toBe(400);
    const thread=(await call('get',`/${id}?limit=1`)).body.data.pagination.nextCursor,second=(await create()).body.data.ticket.id;
    expect((await call('get',`/${second}?limit=1&cursor=${encodeURIComponent(thread)}`)).status).toBe(400);
    expect((await call('get','?cursor=not-json')).status).toBe(400);
  });
  test.each(['OPEN','IN_PROGRESS','WAITING_FOR_USER'])('reply to %s preserves expected state without touching other tickets',async status=>{
    const id=(await create()).body.data.ticket.id,otherTicket=(await create(body(),other)).body.data.ticket.id;
    await pool.query('UPDATE support.tickets SET status=$1 WHERE id=$2',[status,id]);
    const before=(await pool.query('SELECT * FROM support.tickets WHERE id=$1',[otherTicket])).rows[0];
    const response=await reply(id);expect(response.status).toBe(201);expect(response.body.data.ticket.status).toBe(status==='WAITING_FOR_USER'?'OPEN':status);expect(response.body.data.ticket.messageCount).toBe(2);
    expect((await pool.query('SELECT * FROM support.tickets WHERE id=$1',[otherTicket])).rows[0]).toEqual(before);
  });
  test.each(['RESOLVED','CLOSED'])('new reply to %s conflicts but an earlier identical retry remains idempotent',async status=>{
    const initial=body(),id=(await create(initial)).body.data.ticket.id,input={message:'Already submitted',clientRequestId:randomUUID()};
    const first=await reply(id,input);await pool.query('UPDATE support.tickets SET status=$1 WHERE id=$2',[status,id]);
    expect((await reply(id)).status).toBe(409);const retry=await reply(id,input);expect(retry.status).toBe(200);expect(retry.body.data.created).toBe(false);expect(retry.body.data.message.id).toBe(first.body.data.message.id);
    expect((await reply(id,{...input,message:'Changed'})).body.code).toBe('SUPPORT.IDEMPOTENCY_CONFLICT');
    expect((await reply(id,{message:initial.message,clientRequestId:initial.clientRequestId})).status).toBe(409);
    expect((await create(initial)).status).toBe(200);expect((await pool.query('SELECT * FROM support.messages')).rows).toHaveLength(2);
  });
  test('create rate limit is per actor, serialized across concurrent requests, and excludes retries',async()=>{
    const first=body();await create(first);for(let i=0;i<3;i++)expect((await create()).status).toBe(201);
    const results=await Promise.all([create(),create()]);expect(results.map(r=>r.status).sort()).toEqual([201,429]);
    expect((await create(first)).status).toBe(200);expect((await create(body(),other)).status).toBe(201);
    expect((await pool.query("SELECT * FROM support.access_audit WHERE outcome='RATE_LIMITED'")).rows).toHaveLength(1);
  });
  test('reply rate limit spans tickets and excludes initial messages and identical retries',async()=>{
    const first=(await create()).body.data.ticket.id,second=(await create()).body.data.ticket.id;
    const input={message:'Retry safe',clientRequestId:randomUUID()};await reply(first,input);
    for(let i=0;i<28;i++)await pool.query(`INSERT INTO support.messages(ticket_id,sender_user_id,message,client_request_id,request_hash)
      VALUES($1,$2,'Previous reply',$3,'hash')`,[first,user,randomUUID()]);
    const results=await Promise.all([reply(first),reply(second)]);expect(results.map(r=>r.status).sort()).toEqual([201,429]);
    expect((await reply(first,input)).status).toBe(200);expect((await reply(first)).body.code).toBe('SUPPORT.RATE_LIMITED');
    await pool.query("UPDATE support.messages SET created_at=clock_timestamp()-interval '2 hours' WHERE NOT is_initial");
    expect((await reply(second)).status).toBe(201);
  });
  test.each(['CREATE','LIST','DETAIL','REPLY'])('%s fails closed on audit failure with no ticket/message/status change',async action=>{
    const id=(await create()).body.data.ticket.id;await pool.query("UPDATE support.tickets SET status='WAITING_FOR_USER' WHERE id=$1",[id]);
    const snapshot=async()=>({tickets:(await pool.query('SELECT * FROM support.tickets ORDER BY id')).rows,messages:(await pool.query('SELECT * FROM support.messages ORDER BY id')).rows,audits:(await pool.query('SELECT * FROM support.access_audit ORDER BY id')).rows});
    const before=await snapshot();failAudit=true;
    const result=action==='CREATE'?await create():action==='LIST'?await call('get'):action==='DETAIL'?await call('get',`/${id}`):await reply(id);
    expect(result.status).toBe(500);expect(JSON.stringify(result.body)).not.toMatch(/Private support text|private audit/);expect(result.body.data).toBeUndefined();expect(await snapshot()).toEqual(before);
  });
  test('support operations never mutate profiles, identities, sessions, account state or unrelated business records',async()=>{
    const tables=['auth.users','auth.sessions','users.profiles','users.unrelated_marker','users.account_moderation_restrictions'];
    const snapshot=()=>Promise.all(tables.map(async table=>(await pool.query(`SELECT * FROM ${table} ORDER BY 1`)).rows));const before=await snapshot();
    const id=(await create()).body.data.ticket.id;await reply(id);await call('get');await call('get',`/${id}`);expect(await snapshot()).toEqual(before);
    await pool.query(migration);expect(await snapshot()).toEqual(before);expect((await call('get',`/${id}`)).status).toBe(200);
  });
  test('restriction revocation or inactive actor is checked inside the transaction and audited',async()=>{
    const id=(await create()).body.data.ticket.id;await pool.query("UPDATE auth.users SET status='INACTIVE' WHERE id=$1",[user]);
    expect((await create()).status).toBe(403);expect((await call('get',`/${id}`)).status).toBe(403);
    await pool.query("UPDATE auth.users SET status='ACTIVE' WHERE id=$1",[user]);await pool.query('INSERT INTO users.account_moderation_restrictions VALUES($1,NULL)',[user]);
    expect((await reply(id)).status).toBe(403);expect((await call('get')).status).toBe(403);
    expect((await pool.query("SELECT * FROM support.access_audit WHERE outcome='DENIED'")).rows).toHaveLength(4);
    await pool.query("UPDATE users.account_moderation_restrictions SET expires_at=clock_timestamp()-interval '1 hour'");expect((await reply(id)).status).toBe(201);
  });
  test('all four routes require app authentication and unsupported mutations remain unavailable',async()=>{
    const id=(await create()).body.data.ticket.id;
    for(const [method,suffix]of [['post',''],['get',''],['get',`/${id}`],['post',`/${id}/replies`]])expect((await request(app)[method]('/api/v1/support/tickets'+suffix)).status).toBe(401);
    for(const method of ['patch','put','delete'])expect((await call(method,`/${id}`,{status:'CLOSED'})).status).toBe(404);
  });
  test('invalid fields/IDs, owner/sender/internal/status injection, body-on-GET and unknown filters are rejected',async()=>{
    const id=(await create()).body.data.ticket.id;
    for(const input of [body({subject:' '}),body({subject:'x'.repeat(151)}),body({message:' '}),body({message:'x'.repeat(4001)}),body({message:'a\0b'}),body({category:'INVALID'}),body({clientRequestId:'bad'}),body({userId:other}),body({status:'CLOSED'}),body({attachments:[]})])expect((await create(input)).status).toBe(400);
    for(const extra of [{senderType:'STAFF'},{senderUserId:other},{isInternal:true},{status:'RESOLVED'}])expect((await reply(id,{message:'injected',clientRequestId:randomUUID(),...extra})).status).toBe(400);
    for(const suffix of ['?userId='+other,'?limit=0','?limit=51','?status=BAD','?limit=1&limit=2','/bad',`/${id}?status=OPEN`])expect((await call('get',suffix)).status).toBe(400);
    expect((await call('get','',{userId:other})).status).toBe(400);expect((await call('post','?userId='+other,body())).status).toBe(400);
    expect((await reply(id,{message:'bad',clientRequestId:randomUUID(),ticketId:randomUUID()})).status).toBe(400);
  });
});
