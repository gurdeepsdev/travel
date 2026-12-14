import {jest} from '@jest/globals';
import pg from 'pg';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {userInfo} from 'node:os';
import {randomUUID} from 'node:crypto';
import {createProfileEmailService} from '../../../src/modules/users/email/profile-email.service.js';

let directory,pool,service,owner,other,delivery;
const migration=readFileSync(new URL('../../../src/database/migrations/100_profile_email_verification.sql',import.meta.url),'utf8');
const tx=async callback=>{
  const client=await pool.connect();
  try{await client.query('BEGIN');const result=await callback(client);await client.query('COMMIT');return result;}
  catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
};
const email=async id=>(await pool.query('SELECT email,email_verified_at FROM users.profiles WHERE user_id=$1',[id])).rows[0];
const input=(sent,otp='123456')=>({challengeId:sent.challengeId,email:sent.email,otp});

(process.env.RUN_PROFILE_EMAIL_DB_TESTS==='1'?describe:describe.skip)('profile email verification on isolated PostgreSQL',()=>{
  beforeAll(async()=>{
    directory=mkdtempSync('/tmp/artictern-profile-email-');
    execFileSync('initdb',['-D',`${directory}/data`,'--auth=trust','--no-locale','--encoding=UTF8'],{stdio:'pipe'});
    execFileSync('pg_ctl',['-D',`${directory}/data`,'-l',`${directory}/pg.log`,'-o',`-k ${directory} -h ''`,'-w','start'],{stdio:'pipe'});
    pool=new pg.Pool({host:directory,user:userInfo().username,database:'postgres'});
    await pool.query(`CREATE SCHEMA auth;CREATE SCHEMA users;
      CREATE TABLE auth.users(id uuid PRIMARY KEY,status text);
      CREATE TABLE auth.identities(id uuid PRIMARY KEY,user_id uuid,provider text,provider_identifier text);
      CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid);
      CREATE TABLE auth.otp_requests(id uuid PRIMARY KEY,identifier text);
      CREATE TABLE users.profiles(user_id uuid PRIMARY KEY REFERENCES auth.users(id),deleted_at timestamptz,updated_at timestamptz);`);
    await pool.query(migration);
  },30000);
  afterAll(async()=>{
    await pool?.end();
    if(directory){try{execFileSync('pg_ctl',['-D',`${directory}/data`,'-m','fast','-w','stop'],{stdio:'pipe'});}finally{rmSync(directory,{recursive:true,force:true});}}
  });
  beforeEach(async()=>{
    await pool.query('TRUNCATE auth.users,auth.identities,auth.sessions,auth.otp_requests CASCADE');
    [owner,other]=[randomUUID(),randomUUID()];
    for(const id of [owner,other]){
      await pool.query("INSERT INTO auth.users VALUES($1,'ACTIVE');",[id]);
      await pool.query('INSERT INTO users.profiles(user_id) VALUES($1)',[id]);
    }
    delivery={assertConfigured:jest.fn(),send:jest.fn(async()=>({reference:randomUUID(),expiresAt:new Date(Date.now()+600000)})),verify:jest.fn(async(_ref,otp)=>otp==='123456')};
    service=createProfileEmailService({database:{transaction:tx},delivery});
  });
  test('send keeps old email unchanged; verification atomically replaces it and exposes no provider secret',async()=>{
    await pool.query("UPDATE users.profiles SET email='old@example.test',email_verified_at=now() WHERE user_id=$1",[owner]);
    const sent=await service.send(owner,'new@example.test');
    expect(await email(owner)).toMatchObject({email:'old@example.test'});
    expect(sent).toEqual({challengeId:expect.any(String),email:'new@example.test',expiresAt:expect.any(Date),resendAfterSeconds:60});
    expect(sent.expiresAt.getTime()-Date.now()).toBeLessThanOrEqual(300000);
    const result=await service.verify(owner,input(sent));
    expect(result).toMatchObject({email:'new@example.test',emailVerified:true,emailVerifiedAt:expect.any(Date)});
    expect(await email(owner)).toMatchObject({email:'new@example.test',email_verified_at:result.emailVerifiedAt});
    expect(await email(other)).toEqual({email:null,email_verified_at:null});
  });
  test('email can be added for a profile without one',async()=>{
    const sent=await service.send(owner,'first@example.test');
    expect(await email(owner)).toEqual({email:null,email_verified_at:null});
    await service.verify(owner,input(sent));expect((await email(owner)).email).toBe('first@example.test');
  });
  test('wrong user, email, challenge, expired and consumed codes are rejected without upstream verification',async()=>{
    const sent=await service.send(owner,'new@example.test');
    for(const [id,body] of [[other,input(sent)],[owner,{...input(sent),email:'other@example.test'}],[owner,{...input(sent),challengeId:randomUUID()}]])
      await expect(service.verify(id,body)).rejects.toMatchObject({code:'USER.EMAIL_OTP_INVALID',statusCode:400});
    await pool.query("UPDATE users.profile_email_challenges SET expires_at=now()-interval '1 second' WHERE id=$1",[sent.challengeId]);
    await expect(service.verify(owner,input(sent))).rejects.toMatchObject({statusCode:400});
    await pool.query("UPDATE users.profile_email_challenges SET expires_at=now()+interval '1 minute',consumed_at=now() WHERE id=$1",[sent.challengeId]);
    await expect(service.verify(owner,input(sent))).rejects.toMatchObject({statusCode:400});
    expect(delivery.verify).not.toHaveBeenCalled();expect((await email(owner)).email).toBeNull();
  });
  test('five invalid attempts persist and block subsequent correct codes',async()=>{
    const sent=await service.send(owner,'new@example.test');
    for(let i=0;i<5;i++)await expect(service.verify(owner,input(sent,'000000'))).rejects.toMatchObject({statusCode:400});
    await expect(service.verify(owner,input(sent))).rejects.toMatchObject({statusCode:400});
    expect(delivery.verify).toHaveBeenCalledTimes(5);
    expect((await pool.query('SELECT attempts FROM users.profile_email_challenges WHERE id=$1',[sent.challengeId])).rows[0].attempts).toBe(5);
    expect((await email(owner)).email).toBeNull();
  });
  test('successful codes are single-use, including concurrent verification',async()=>{
    const sent=await service.send(owner,'new@example.test');
    const results=await Promise.allSettled([service.verify(owner,input(sent)),service.verify(owner,input(sent))]);
    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
    expect(results.find(r=>r.status==='rejected').reason.statusCode).toBe(400);
    expect(delivery.verify).toHaveBeenCalledTimes(1);
  });
  test('resend cooldown is user-wide and concurrent sends create only one challenge',async()=>{
    const results=await Promise.allSettled([service.send(owner,'a@example.test'),service.send(owner,'b@example.test')]);
    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
    expect(results.find(r=>r.status==='rejected').reason.statusCode).toBe(429);
    expect(delivery.send).toHaveBeenCalledTimes(1);
  });
  test('five sends per hour are allowed with cooldown, then blocked',async()=>{
    for(let i=0;i<5;i++){
      await service.send(owner,`email${i}@example.test`);
      await pool.query("UPDATE users.profile_email_challenges SET created_at=now()-interval '61 seconds' WHERE user_id=$1",[owner]);
    }
    await expect(service.send(owner,'last@example.test')).rejects.toMatchObject({statusCode:429});
    expect(delivery.send).toHaveBeenCalledTimes(5);
  });
  test('successful resend invalidates old codes and failed delivery leaves old code/email usable',async()=>{
    const old=await service.send(owner,'old@example.test');
    await pool.query("UPDATE users.profile_email_challenges SET created_at=now()-interval '61 seconds' WHERE user_id=$1",[owner]);
    delivery.send.mockRejectedValueOnce(Error('delivery unavailable'));
    await expect(service.send(owner,'failed@example.test')).rejects.toThrow();
    expect((await pool.query('SELECT consumed_at FROM users.profile_email_challenges WHERE id=$1',[old.challengeId])).rows[0].consumed_at).toBeNull();
    const latest=await service.send(owner,'latest@example.test');
    await expect(service.verify(owner,input(old))).rejects.toMatchObject({statusCode:400});
    expect((await service.verify(owner,input(latest))).email).toBe('latest@example.test');
  });
  test('duplicate verified email is rejected case insensitively, including races',async()=>{
    const a=await service.send(owner,'shared@example.test'),b=await service.send(other,'shared@example.test');
    const results=await Promise.allSettled([service.verify(owner,input(a)),service.verify(other,input(b))]);
    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
    expect(results.find(r=>r.status==='rejected').reason).toMatchObject({code:'USER.EMAIL_UNAVAILABLE',statusCode:409});
    const loser=results[0].status==='rejected'?owner:other;
    expect((await email(loser)).email).toBeNull();
    await expect(service.send(loser,'shared@example.test')).rejects.toMatchObject({statusCode:409});
  });
  test('same verified email, inactive and deleted users cannot request a code',async()=>{
    await pool.query("UPDATE users.profiles SET email='same@example.test',email_verified_at=now() WHERE user_id=$1",[owner]);
    await expect(service.send(owner,'same@example.test')).rejects.toMatchObject({statusCode:409});
    await pool.query("UPDATE auth.users SET status='SUSPENDED' WHERE id=$1",[owner]);
    await expect(service.send(owner,'new@example.test')).rejects.toMatchObject({statusCode:404});
    await pool.query('UPDATE users.profiles SET deleted_at=now() WHERE user_id=$1',[other]);
    await expect(service.send(other,'new@example.test')).rejects.toMatchObject({statusCode:404});
    expect(delivery.send).not.toHaveBeenCalled();
  });
  test('provider verification failure rolls back without changing email or consuming code',async()=>{
    const sent=await service.send(owner,'new@example.test');delivery.verify.mockRejectedValue(Error('outage'));
    await expect(service.verify(owner,input(sent))).rejects.toThrow();
    expect((await email(owner)).email).toBeNull();
    expect((await pool.query('SELECT attempts,consumed_at FROM users.profile_email_challenges WHERE id=$1',[sent.challengeId])).rows[0]).toEqual({attempts:0,consumed_at:null});
  });
  test('auth identities, login OTPs and sessions are untouched; migration is repeatable',async()=>{
    await pool.query("INSERT INTO auth.identities VALUES($1,$2,'email','login@example.test')",[randomUUID(),owner]);
    await pool.query('INSERT INTO auth.sessions VALUES($1,$2)',[randomUUID(),owner]);
    await pool.query("INSERT INTO auth.otp_requests VALUES($1,'login@example.test')",[randomUUID()]);
    const snapshot=async()=>Promise.all(['identities','sessions','otp_requests'].map(async table=>(await pool.query(`SELECT * FROM auth.${table} ORDER BY id`)).rows));
    const before=await snapshot();const sent=await service.send(owner,'contact@example.test');await service.verify(owner,input(sent));
    await pool.query(migration);expect(await snapshot()).toEqual(before);
  });
  test('a code expiring during provider verification cannot update the email',async()=>{
    const sent=await service.send(owner,'new@example.test');
    // Simulate expiry on the same transaction connection without a second row-locking query.
    const database={transaction:fn=>tx(client=>fn({query:async(sql,params)=>{
      if(sql.includes('SET attempts=attempts+1'))await client.query("UPDATE users.profile_email_challenges SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[sent.challengeId]);
      return client.query(sql,params);
    }}))};
    const timed=createProfileEmailService({database,delivery});
    await expect(timed.verify(owner,input(sent))).rejects.toMatchObject({statusCode:400});
    expect((await email(owner)).email).toBeNull();
  });
  test('a database failure after email update rolls back both email and challenge consumption',async()=>{
    await pool.query("UPDATE users.profiles SET email='old@example.test',email_verified_at=now() WHERE user_id=$1",[owner]);
    const sent=await service.send(owner,'new@example.test');
    const database={transaction:fn=>tx(client=>fn({query:(sql,params)=>{
      if(sql.includes('SET consumed_at=clock_timestamp()'))throw Error('simulated DB failure');
      return client.query(sql,params);
    }}))};
    await expect(createProfileEmailService({database,delivery}).verify(owner,input(sent))).rejects.toThrow('simulated DB failure');
    expect((await email(owner)).email).toBe('old@example.test');
    expect((await pool.query('SELECT consumed_at FROM users.profile_email_challenges WHERE id=$1',[sent.challengeId])).rows[0].consumed_at).toBeNull();
  });
});
