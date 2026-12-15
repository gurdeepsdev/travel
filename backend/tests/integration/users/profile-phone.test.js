import {jest} from '@jest/globals';
import pg from 'pg';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {userInfo} from 'node:os';
import {randomUUID} from 'node:crypto';
import {createProfilePhoneService} from '../../../src/modules/users/phone/profile-phone.service.js';

let directory,pool,service,owner,other,delivery;
const migration=readFileSync(new URL('../../../src/database/migrations/102_profile_phone_verification.sql',import.meta.url),'utf8');
const tx=async callback=>{
  const client=await pool.connect();
  try{await client.query('BEGIN');const result=await callback(client);await client.query('COMMIT');return result;}
  catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
};
const phone=async id=>(await pool.query('SELECT phone,phone_verified_at FROM users.profiles WHERE user_id=$1',[id])).rows[0];
const input=(sent,otp='123456')=>({challengeId:sent.challengeId,phone:sent.phone,otp});

(process.env.RUN_PROFILE_PHONE_DB_TESTS==='1'?describe:describe.skip)('profile phone verification on isolated PostgreSQL',()=>{
  beforeAll(async()=>{
    directory=mkdtempSync('/tmp/artictern-profile-phone-');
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
    service=createProfilePhoneService({database:{transaction:tx},delivery});
  });
  test('send keeps old phone unchanged; verification atomically replaces it and exposes no provider secret',async()=>{
    await pool.query("UPDATE users.profiles SET phone='+919876543210',phone_verified_at=now() WHERE user_id=$1",[owner]);
    const sent=await service.send(owner,'+919876543211');
    expect(await phone(owner)).toMatchObject({phone:'+919876543210'});
    expect(sent).toEqual({challengeId:expect.any(String),phone:'+919876543211',expiresAt:expect.any(Date),resendAfterSeconds:60});
    expect(sent.expiresAt.getTime()-Date.now()).toBeLessThanOrEqual(300000);
    const result=await service.verify(owner,input(sent));
    expect(result).toMatchObject({phone:'+919876543211',phoneVerified:true,phoneVerifiedAt:expect.any(Date)});
    expect(await phone(owner)).toMatchObject({phone:'+919876543211',phone_verified_at:result.phoneVerifiedAt});
    expect(await phone(other)).toEqual({phone:null,phone_verified_at:null});
  });
  test('phone can be added for a profile without one',async()=>{
    const sent=await service.send(owner,'+919876543400');
    expect(await phone(owner)).toEqual({phone:null,phone_verified_at:null});
    await service.verify(owner,input(sent));expect((await phone(owner)).phone).toBe('+919876543400');
  });
  test('local and international representations share verified ownership',async()=>{
    const sent=await service.send(owner,'9876543210');
    expect(sent.phone).toBe('+919876543210');
    await service.verify(owner,{...input(sent),phone:'9876543210'});
    await expect(service.send(other,'+919876543210')).rejects.toMatchObject({statusCode:409});
  });
  test('wrong user, phone, challenge, expired and consumed codes are rejected without upstream verification',async()=>{
    const sent=await service.send(owner,'+919876543211');
    for(const [id,body] of [[other,input(sent)],[owner,{...input(sent),phone:'+919876543401'}],[owner,{...input(sent),challengeId:randomUUID()}]])
      await expect(service.verify(id,body)).rejects.toMatchObject({code:'USER.PHONE_OTP_INVALID',statusCode:400});
    await pool.query("UPDATE users.profile_phone_challenges SET expires_at=now()-interval '1 second' WHERE id=$1",[sent.challengeId]);
    await expect(service.verify(owner,input(sent))).rejects.toMatchObject({statusCode:400});
    await pool.query("UPDATE users.profile_phone_challenges SET expires_at=now()+interval '1 minute',consumed_at=now() WHERE id=$1",[sent.challengeId]);
    await expect(service.verify(owner,input(sent))).rejects.toMatchObject({statusCode:400});
    expect(delivery.verify).not.toHaveBeenCalled();expect((await phone(owner)).phone).toBeNull();
  });
  test('five invalid attempts persist and block subsequent correct codes',async()=>{
    const sent=await service.send(owner,'+919876543211');
    for(let i=0;i<5;i++)await expect(service.verify(owner,input(sent,'000000'))).rejects.toMatchObject({statusCode:400});
    await expect(service.verify(owner,input(sent))).rejects.toMatchObject({statusCode:400});
    expect(delivery.verify).toHaveBeenCalledTimes(5);
    expect((await pool.query('SELECT attempts FROM users.profile_phone_challenges WHERE id=$1',[sent.challengeId])).rows[0].attempts).toBe(5);
    expect((await phone(owner)).phone).toBeNull();
  });
  test('successful codes are single-use, including concurrent verification',async()=>{
    const sent=await service.send(owner,'+919876543211');
    const results=await Promise.allSettled([service.verify(owner,input(sent)),service.verify(owner,input(sent))]);
    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
    expect(results.find(r=>r.status==='rejected').reason.statusCode).toBe(400);
    expect(delivery.verify).toHaveBeenCalledTimes(1);
  });
  test('resend cooldown is user-wide and concurrent sends create only one challenge',async()=>{
    const results=await Promise.allSettled([service.send(owner,'+919876543212'),service.send(owner,'+919876543213')]);
    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
    expect(results.find(r=>r.status==='rejected').reason.statusCode).toBe(429);
    expect(delivery.send).toHaveBeenCalledTimes(1);
  });
  test('five sends per hour are allowed with cooldown, then blocked',async()=>{
    for(let i=0;i<5;i++){
      await service.send(owner,`+9198765433${i}0`);
      await pool.query("UPDATE users.profile_phone_challenges SET created_at=now()-interval '61 seconds' WHERE user_id=$1",[owner]);
    }
    await expect(service.send(owner,'+919876543402')).rejects.toMatchObject({statusCode:429});
    expect(delivery.send).toHaveBeenCalledTimes(5);
  });
  test('successful resend invalidates old codes and failed delivery leaves old code/phone usable',async()=>{
    const old=await service.send(owner,'+919876543210');
    await pool.query("UPDATE users.profile_phone_challenges SET created_at=now()-interval '61 seconds' WHERE user_id=$1",[owner]);
    delivery.send.mockRejectedValueOnce(Error('delivery unavailable'));
    await expect(service.send(owner,'+919876543403')).rejects.toThrow();
    expect((await pool.query('SELECT consumed_at FROM users.profile_phone_challenges WHERE id=$1',[old.challengeId])).rows[0].consumed_at).toBeNull();
    const latest=await service.send(owner,'+919876543404');
    await expect(service.verify(owner,input(old))).rejects.toMatchObject({statusCode:400});
    expect((await service.verify(owner,input(latest))).phone).toBe('+919876543404');
  });
  test('duplicate verified phone is rejected after normalization, including races',async()=>{
    const a=await service.send(owner,'+919876543405'),b=await service.send(other,'+919876543405');
    const results=await Promise.allSettled([service.verify(owner,input(a)),service.verify(other,input(b))]);
    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
    expect(results.find(r=>r.status==='rejected').reason).toMatchObject({code:'USER.PHONE_UNAVAILABLE',statusCode:409});
    const loser=results[0].status==='rejected'?owner:other;
    expect((await phone(loser)).phone).toBeNull();
    await expect(service.send(loser,'+919876543405')).rejects.toMatchObject({statusCode:409});
  });
  test('same verified phone, inactive and deleted users cannot request a code',async()=>{
    await pool.query("UPDATE users.profiles SET phone='+919876543406',phone_verified_at=now() WHERE user_id=$1",[owner]);
    await expect(service.send(owner,'+919876543406')).rejects.toMatchObject({statusCode:409});
    await pool.query("UPDATE auth.users SET status='SUSPENDED' WHERE id=$1",[owner]);
    await expect(service.send(owner,'+919876543211')).rejects.toMatchObject({statusCode:404});
    await pool.query('UPDATE users.profiles SET deleted_at=now() WHERE user_id=$1',[other]);
    await expect(service.send(other,'+919876543211')).rejects.toMatchObject({statusCode:404});
    expect(delivery.send).not.toHaveBeenCalled();
  });
  test('provider verification failure rolls back without changing phone or consuming code',async()=>{
    const sent=await service.send(owner,'+919876543211');delivery.verify.mockRejectedValue(Error('outage'));
    await expect(service.verify(owner,input(sent))).rejects.toThrow();
    expect((await phone(owner)).phone).toBeNull();
    expect((await pool.query('SELECT attempts,consumed_at FROM users.profile_phone_challenges WHERE id=$1',[sent.challengeId])).rows[0]).toEqual({attempts:0,consumed_at:null});
  });
  test('auth identities, login OTPs and sessions are untouched; migration is repeatable',async()=>{
    await pool.query("INSERT INTO auth.identities VALUES($1,$2,'phone','+919876543407')",[randomUUID(),owner]);
    await pool.query('INSERT INTO auth.sessions VALUES($1,$2)',[randomUUID(),owner]);
    await pool.query("INSERT INTO auth.otp_requests VALUES($1,'+919876543407')",[randomUUID()]);
    const snapshot=async()=>Promise.all(['identities','sessions','otp_requests'].map(async table=>(await pool.query(`SELECT * FROM auth.${table} ORDER BY id`)).rows));
    const before=await snapshot();const sent=await service.send(owner,'+919876543408');await service.verify(owner,input(sent));
    await pool.query(migration);expect(await snapshot()).toEqual(before);
  });
  test('a code expiring during provider verification cannot update the phone',async()=>{
    const sent=await service.send(owner,'+919876543211');
    // Simulate expiry on the same transaction connection without a second row-locking query.
    const database={transaction:fn=>tx(client=>fn({query:async(sql,params)=>{
      if(sql.includes('SET attempts=attempts+1'))await client.query("UPDATE users.profile_phone_challenges SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[sent.challengeId]);
      return client.query(sql,params);
    }}))};
    const timed=createProfilePhoneService({database,delivery});
    await expect(timed.verify(owner,input(sent))).rejects.toMatchObject({statusCode:400});
    expect((await phone(owner)).phone).toBeNull();
  });
  test('a database failure after phone update rolls back both phone and challenge consumption',async()=>{
    await pool.query("UPDATE users.profiles SET phone='+919876543210',phone_verified_at=now() WHERE user_id=$1",[owner]);
    const sent=await service.send(owner,'+919876543211');
    const database={transaction:fn=>tx(client=>fn({query:(sql,params)=>{
      if(sql.includes('SET consumed_at=clock_timestamp()'))throw Error('simulated DB failure');
      return client.query(sql,params);
    }}))};
    await expect(createProfilePhoneService({database,delivery}).verify(owner,input(sent))).rejects.toThrow('simulated DB failure');
    expect((await phone(owner)).phone).toBe('+919876543210');
    expect((await pool.query('SELECT consumed_at FROM users.profile_phone_challenges WHERE id=$1',[sent.challengeId])).rows[0].consumed_at).toBeNull();
  });
});
