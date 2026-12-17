import {jest} from '@jest/globals';
import pg from 'pg';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {userInfo} from 'node:os';
import {randomUUID} from 'node:crypto';
let pool,directory;
jest.unstable_mockModule('../../../src/database/database-manager.js',()=>({default:{query:(...args)=>pool.query(...args)}}));
const {default:service}=await import('../../../src/modules/auth/services/current-session-device.service.js');
const {default:repository}=await import('../../../src/modules/auth/repositories/sessions.repository.js');
let owner,other,current,sibling,foreign,expired;
const snapshot=async()=> (await pool.query('SELECT * FROM auth.sessions ORDER BY id')).rows;
(process.env.RUN_SESSION_DEVICE_DB_TESTS==='1'?describe:describe.skip)('current device metadata on isolated PostgreSQL',()=>{
  beforeAll(async()=>{
    directory=mkdtempSync('/tmp/artictern-session-device-');
    execFileSync('initdb',['-D',`${directory}/data`,'--auth=trust','--no-locale','--encoding=UTF8'],{stdio:'pipe'});
    execFileSync('pg_ctl',['-D',`${directory}/data`,'-l',`${directory}/pg.log`,'-o',`-k ${directory} -h ''`,'-w','start'],{stdio:'pipe'});
    pool=new pg.Pool({host:directory,user:userInfo().username,database:'postgres'});
    await pool.query(`CREATE SCHEMA auth;CREATE TABLE auth.sessions(
      id uuid PRIMARY KEY,user_id uuid NOT NULL,device_name varchar(50),device_type varchar(100),
      refresh_token_hash text,expires_at timestamp,created_at timestamp DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),ip_address text,user_agent text);`);
  },30000);
  afterAll(async()=>{
    await pool?.end();
    if(directory){try{execFileSync('pg_ctl',['-D',`${directory}/data`,'-m','fast','-w','stop'],{stdio:'pipe'});}finally{rmSync(directory,{recursive:true,force:true});}}
  });
  beforeEach(async()=>{
    await pool.query('TRUNCATE auth.sessions');
    [owner,other,current,sibling,foreign,expired]=Array.from({length:6},()=>randomUUID());
    for(const [id,user,active]of [[current,owner,true],[sibling,owner,true],[foreign,other,true],[expired,owner,false]]){
      await pool.query(`INSERT INTO auth.sessions(id,user_id,device_name,device_type,refresh_token_hash,expires_at,ip_address,user_agent)
        VALUES($1,$2,NULL,NULL,$3,(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')+CASE WHEN $4 THEN interval '1 day' ELSE interval '-1 day' END,'127.0.0.1','Dart')`,[id,user,`hash-${id}`,active]);
    }
  });
  test('updates only current device labels; tokens, expiry, timestamps and every other row are identical',async()=>{
    const before=await snapshot();
    const result=await service.update({sessionId:current,userId:owner,deviceName:'Pixel 9',deviceType:'android'});
    expect(result.session).toMatchObject({id:current,current:true,deviceName:'Pixel 9',deviceType:'android'});
    expect(result.session).not.toHaveProperty('refresh_token_hash');
    const after=await snapshot();
    expect(after).toEqual(before.map(row=>row.id===current?{...row,device_name:'Pixel 9',device_type:'android'}:row));
    expect((await repository.findByUserId(owner)).find(row=>row.id===current)).toMatchObject({device_name:'Pixel 9',device_type:'android'});
  });
  test('partial and repeated updates preserve omitted metadata and session lifetime',async()=>{
    await service.update({sessionId:current,userId:owner,deviceName:'Phone'});
    await service.update({sessionId:current,userId:owner,deviceType:'ios'});
    const before=await snapshot();
    await service.update({sessionId:current,userId:owner,deviceType:'ios'});
    expect(await snapshot()).toEqual(before);
    expect(before.find(row=>row.id===current)).toMatchObject({device_name:'Phone',device_type:'ios'});
  });
  test('expired, nonexistent, removed and other-user sessions are never modified or recreated',async()=>{
    const before=await snapshot();
    for(const sessionId of [expired,foreign,randomUUID()])await expect(service.update({sessionId,userId:owner,deviceName:'Denied'})).rejects.toMatchObject({statusCode:401});
    expect(await snapshot()).toEqual(before);
    await pool.query('DELETE FROM auth.sessions WHERE id=$1',[current]);
    await expect(service.update({sessionId:current,userId:owner,deviceName:'Denied'})).rejects.toMatchObject({statusCode:401});
    expect((await snapshot()).some(row=>row.id===current)).toBe(false);
  });
  test('database error cannot partially alter metadata',async()=>{
    const before=await snapshot();
    await expect(repository.updateCurrentDevice({sessionId:current,userId:owner,deviceName:'New',deviceType:'x'.repeat(101)})).rejects.toThrow();
    expect(await snapshot()).toEqual(before);
  });
});
