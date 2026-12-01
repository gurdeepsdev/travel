import {jest} from '@jest/globals';
import express from 'express';
import request from 'supertest';
import pg from 'pg';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {userInfo} from 'node:os';
import {randomUUID} from 'node:crypto';

let directory,pool,owner,receiver,groupId,assetId;
const notice=jest.fn();
jest.unstable_mockModule('../../../src/database/database-manager.js',()=>({default:{
  query:(...args)=>pool.query(...args),transaction:async fn=>{
    const c=await pool.connect();try{await c.query('BEGIN');const r=await fn(c);await c.query('COMMIT');return r;}
    catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
  },
}}));
jest.unstable_mockModule('../../../src/modules/media/media.repository.js',()=>({default:{}}));
jest.unstable_mockModule('../../../src/modules/groups/group-chat-notices.service.js',()=>({publishGroupNotice:notice}));
jest.unstable_mockModule('../../../src/providers/storage/storage-manager.js',()=>({default:{}}));
jest.unstable_mockModule('../../../src/modules/users/utils/profile-photo-file.util.js',()=>({inspectProfilePhotoFile:jest.fn()}));
jest.unstable_mockModule('../../../src/modules/groups/group-image-upload.middleware.js',()=>({default:(_req,_res,next)=>next()}));
jest.unstable_mockModule('../../../src/middleware/auth.middleware.js',()=>({default:{authenticate:(req,res,next)=>{
  const id=req.get('Authorization')?.replace('Bearer ','');if(!id)return res.status(401).json({success:false});req.user={id};next();
}}}));
const {default:routes}=await import('../../../src/modules/groups/groups.routes.js');
const app=express();app.use(express.json());app.use('/api/v1',routes);
app.use((e,_req,res,_next)=>res.status(e.statusCode??500).json({code:e.code,message:e.message}));
const create=()=>request(app).post(`/api/v1/groups/${groupId}/invitations`).set('Authorization',`Bearer ${owner}`).send({userId:receiver});
const list=(query='')=>request(app).get('/api/v1/users/me/group-invitations'+query).set('Authorization',`Bearer ${receiver}`);
const respond=(id,status)=>request(app).patch('/api/v1/users/me/group-invitations/'+id).set('Authorization',`Bearer ${receiver}`).send({status});
const image=()=>({assetId,url:`/api/v1/media/assets/${assetId}/content`,mimeType:'image/jpeg'});

(process.env.RUN_GROUP_INVITATION_IMAGE_DB_TESTS==='1'?describe:describe.skip)('group invitation cover images on isolated PostgreSQL',()=>{
  beforeAll(async()=>{
    directory=mkdtempSync('/tmp/artictern-invitation-image-');
    execFileSync('initdb',['-D',`${directory}/data`,'--auth=trust','--no-locale','--encoding=UTF8'],{stdio:'pipe'});
    execFileSync('pg_ctl',['-D',`${directory}/data`,'-l',`${directory}/pg.log`,'-o',`-k ${directory} -h ''`,'-w','start'],{stdio:'pipe'});
    pool=new pg.Pool({host:directory,user:userInfo().username,database:'postgres'});
    await pool.query(`CREATE SCHEMA auth;CREATE SCHEMA users;CREATE SCHEMA groups;CREATE SCHEMA media;CREATE SCHEMA itinerary;CREATE SCHEMA trip;
      CREATE TABLE auth.users(id uuid PRIMARY KEY,status text);
      CREATE TABLE users.profiles(user_id uuid PRIMARY KEY,username text,deleted_at timestamp);
      CREATE TABLE users.connections(id uuid DEFAULT gen_random_uuid(),user_low_id uuid,user_high_id uuid);
      CREATE TABLE users.blocked_users(user_id uuid,blocked_user_id uuid);
      CREATE TABLE media.assets(id uuid PRIMARY KEY,mime_type text,is_public boolean,deleted_at timestamp);
      CREATE TABLE groups.groups(id uuid PRIMARY KEY,owner_id uuid,name text,status text,deleted_at timestamp,itinerary_id uuid,cover_asset_id uuid);
      CREATE TABLE groups.group_members(id uuid DEFAULT gen_random_uuid(),group_id uuid,user_id uuid,status text,role text,added_by uuid,removed_at timestamp,removed_by uuid,joined_at timestamp,updated_at timestamp,UNIQUE(group_id,user_id));
      CREATE TABLE groups.group_invitations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),group_id uuid,invited_user_id uuid,invited_by uuid,status text DEFAULT 'PENDING',message text,expires_at timestamp,responded_at timestamp,created_at timestamp DEFAULT clock_timestamp(),updated_at timestamp DEFAULT clock_timestamp());
      CREATE TABLE itinerary.itineraries(id uuid PRIMARY KEY,deleted_at timestamp);
      CREATE TABLE trip.trips(id uuid PRIMARY KEY,itinerary_id uuid);
      CREATE TABLE trip.trip_participants(trip_id uuid,user_id uuid,added_by uuid,status text DEFAULT 'ACTIVE',removed_at timestamp,joined_at timestamp,updated_at timestamp,UNIQUE(trip_id,user_id));`);
  },30000);
  afterAll(async()=>{await pool?.end();if(directory){try{execFileSync('pg_ctl',['-D',`${directory}/data`,'-m','fast','-w','stop'],{stdio:'pipe'});}finally{rmSync(directory,{recursive:true,force:true});}}});
  beforeEach(async()=>{
    await pool.query('TRUNCATE auth.users,users.profiles,users.connections,users.blocked_users,media.assets,groups.groups,groups.group_members,groups.group_invitations,itinerary.itineraries,trip.trips,trip.trip_participants');
    notice.mockClear();owner=randomUUID();receiver=randomUUID();groupId=randomUUID();assetId=randomUUID();
    await pool.query("INSERT INTO auth.users VALUES($1,'ACTIVE'),($2,'ACTIVE');",[owner,receiver]);
    await pool.query('INSERT INTO users.profiles VALUES($1,$3,NULL),($2,$4,NULL)',[owner,receiver,'owner','receiver']);
    await pool.query('INSERT INTO users.connections(user_low_id,user_high_id) VALUES(LEAST($1::uuid,$2::uuid),GREATEST($1::uuid,$2::uuid))',[owner,receiver]);
    await pool.query("INSERT INTO media.assets VALUES($1,'image/jpeg',true,NULL)",[assetId]);
    await pool.query("INSERT INTO groups.groups VALUES($1,$2,'Test group','ACTIVE',NULL,NULL,$3)",[groupId,owner,assetId]);
    await pool.query("INSERT INTO groups.group_members(group_id,user_id,status,role) VALUES($1,$2,'ACTIVE','ADMIN')",[groupId,owner]);
  });
  test('create, idempotent create, list, accept and idempotent accept carry the same image',async()=>{
    const first=await create();expect(first.status).toBe(200);expect(first.body.data.invitation.coverImage).toEqual(image());
    const id=first.body.data.invitation.id;
    const retry=await create();expect(retry.body.data).toMatchObject({created:false,invitation:{id,coverImage:image()}});
    expect((await list()).body.data.invitations[0]).toMatchObject({id,status:'PENDING',coverImage:image()});
    const accepted=await respond(id,'ACCEPTED');expect(accepted.status).toBe(200);
    expect(accepted.body.data).toMatchObject({updated:true,invitation:{id,status:'ACCEPTED',coverImage:image()}});
    expect((await respond(id,'ACCEPTED')).body.data).toMatchObject({updated:false,invitation:{coverImage:image()}});
    expect((await list('?status=ACCEPTED')).body.data.invitations[0].coverImage).toEqual(image());
    expect((await pool.query("SELECT * FROM groups.group_members WHERE group_id=$1 AND user_id=$2 AND status='ACTIVE'",[groupId,receiver])).rows).toHaveLength(1);
    expect(notice).toHaveBeenCalledTimes(1);
  });
  test('decline and repeated decline retain image without adding membership',async()=>{
    const id=(await create()).body.data.invitation.id;
    for(const updated of [true,false]){const r=await respond(id,'DECLINED');expect(r.status).toBe(200);expect(r.body.data).toMatchObject({updated,invitation:{status:'DECLINED',coverImage:image()}});}
    expect((await pool.query('SELECT * FROM groups.group_members WHERE user_id=$1',[receiver])).rows).toHaveLength(0);
    expect(notice).not.toHaveBeenCalled();
  });
  test.each(['missing','deleted','private','non-image'])('%s image maps to null on all invitation paths',async kind=>{
    if(kind==='missing')await pool.query('UPDATE groups.groups SET cover_asset_id=NULL');
    if(kind==='deleted')await pool.query('UPDATE media.assets SET deleted_at=now()');
    if(kind==='private')await pool.query('UPDATE media.assets SET is_public=false');
    if(kind==='non-image')await pool.query("UPDATE media.assets SET mime_type='application/pdf'");
    const first=await create();expect(first.status).toBe(200);expect(first.body.data.invitation.coverImage).toBeNull();
    expect((await create()).body.data.invitation.coverImage).toBeNull();
    expect((await list()).body.data.invitations[0].coverImage).toBeNull();
    expect((await respond(first.body.data.invitation.id,'ACCEPTED')).body.data.invitation.coverImage).toBeNull();
  });
  test('returns current group image rather than an invitation-time snapshot',async()=>{
    const id=(await create()).body.data.invitation.id;
    assetId=randomUUID();await pool.query("INSERT INTO media.assets VALUES($1,'image/jpeg',true,NULL)",[assetId]);
    await pool.query('UPDATE groups.groups SET cover_asset_id=$1',[assetId]);
    expect((await list()).body.data.invitations[0].coverImage).toEqual(image());
    expect((await respond(id,'ACCEPTED')).body.data.invitation.coverImage).toEqual(image());
  });
  test('linked group acceptance preserves trip participation and itinerary identity',async()=>{
    const itineraryId=randomUUID(),tripId=randomUUID();
    await pool.query('INSERT INTO itinerary.itineraries VALUES($1,NULL)',[itineraryId]);
    await pool.query('INSERT INTO trip.trips VALUES($1,$2)',[tripId,itineraryId]);
    await pool.query('UPDATE groups.groups SET itinerary_id=$1',[itineraryId]);
    const first=await create();expect(first.status).toBe(200);
    expect(first.body.data.invitation).toMatchObject({itineraryId,coverImage:image()});
    expect((await list()).body.data.invitations[0]).toMatchObject({itineraryId,coverImage:image()});
    const accepted=await respond(first.body.data.invitation.id,'ACCEPTED');
    expect(accepted.status).toBe(200);expect(accepted.body.data.invitation).toMatchObject({itineraryId,coverImage:image()});
    expect((await pool.query('SELECT user_id,status FROM trip.trip_participants WHERE trip_id=$1',[tripId])).rows).toEqual([{user_id:receiver,status:'ACTIVE'}]);
  });
  test('status, expiry, recipient isolation and pagination remain unchanged',async()=>{
    const id=(await create()).body.data.invitation.id;
    await pool.query("UPDATE groups.group_invitations SET expires_at=now()-INTERVAL '1 day'");
    const expired=await list('?status=EXPIRED&limit=1');expect(expired.status).toBe(200);
    expect(expired.body.data).toMatchObject({invitations:[{id,status:'EXPIRED',coverImage:image()}],pagination:{hasMore:false,nextCursor:null}});
    expect((await list('?status=PENDING')).body.data.invitations).toHaveLength(0);
    const hidden=await request(app).get('/api/v1/users/me/group-invitations').set('Authorization',`Bearer ${owner}`);
    expect(hidden.body.data.invitations).toHaveLength(0);
    const denied=await request(app).patch('/api/v1/users/me/group-invitations/'+id).set('Authorization',`Bearer ${owner}`).send({status:'ACCEPTED'});
    expect(denied.status).toBe(404);
    expect((await respond(id,'ACCEPTED')).body.code).toBe('GROUP.INVITATION_EXPIRED');
  });
});
