import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import pg from 'pg';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { userInfo } from 'node:os';
import { randomUUID } from 'node:crypto';

let directory, pool, admin, group, otherGroup;
jest.unstable_mockModule('../../../src/database/database-manager.js', () => ({ default: {
  query: (...args) => pool.query(...args),
} }));
jest.unstable_mockModule('../../../src/modules/media/media.repository.js', () => ({ default: {} }));
jest.unstable_mockModule('../../../src/modules/groups/group-chat-notices.service.js', () => ({ publishGroupNotice: jest.fn() }));
jest.unstable_mockModule('../../../src/providers/storage/storage-manager.js', () => ({ default: {} }));
jest.unstable_mockModule('../../../src/modules/users/utils/profile-photo-file.util.js', () => ({ inspectProfilePhotoFile: jest.fn() }));
jest.unstable_mockModule('../../../src/modules/groups/group-image-upload.middleware.js', () => ({ default: (_req,_res,next)=>next() }));
jest.unstable_mockModule('../../../src/middleware/auth.middleware.js', () => ({ default: { authenticate: (req,res,next) => {
  const token=req.get('Authorization')?.replace('Bearer ','');
  if(!token) return res.status(401).json({success:false});
  req.user={id:token}; next();
} } }));
const { default: routes } = await import('../../../src/modules/groups/groups.routes.js');
const { listGroupInviteCandidatesSchema } = await import('../../../src/modules/groups/groups.validation.js');
const app=express();app.use(express.json());app.use('/api/v1',routes);
app.use((e,_req,res,_next)=>res.status(e.statusCode??500).json({code:e.code,message:e.message}));
const api=(query='',user=admin,id=group)=>request(app).get(`/api/v1/groups/${id}/invite-candidates${query}`).set('Authorization',`Bearer ${user}`);
async function person({connected=true,status='ACTIVE',deleted=false}={}){
  const id=randomUUID();
  await pool.query('INSERT INTO auth.users VALUES($1,$2)',[id,status]);
  await pool.query('INSERT INTO users.profiles(user_id,username,display_name,deleted_at) VALUES($1,$2,$3,$4)',[id,id,'Test user',deleted?new Date():null]);
  if(connected)await pool.query(`INSERT INTO users.connections VALUES($1,LEAST($2::uuid,$3::uuid),GREATEST($2::uuid,$3::uuid),'2026-01-01 00:00:00.123456')`,[randomUUID(),admin,id]);
  return id;
}
async function invite(user,status='PENDING',expired=false,groupId=group){
  const id=randomUUID();
  await pool.query(`INSERT INTO groups.group_invitations VALUES($1,$2,$3,$4,$5,CURRENT_TIMESTAMP+($6::int*INTERVAL '1 day'),CURRENT_TIMESTAMP)`,[id,groupId,user,admin,status,expired?-1:1]);
  return id;
}
test('strict candidate query validation',()=>{
  const parse=query=>listGroupInviteCandidatesSchema.safeParse({params:{groupId:randomUUID()},query});
  expect(parse({}).data.query.limit).toBe(20);
  for(const query of [{limit:0},{limit:51},{limit:1.5},{cursor:''},{userId:randomUUID()}])expect(parse(query).success).toBe(false);
});

(process.env.RUN_GROUP_CANDIDATES_DB_TESTS==='1'?describe:describe.skip)('invite candidates API on isolated PostgreSQL',()=>{
  beforeAll(async()=>{
    directory=mkdtempSync('/tmp/artictern-group-candidates-');
    execFileSync('initdb',['-D',`${directory}/data`,'--auth=trust','--no-locale','--encoding=UTF8'],{stdio:'pipe'});
    execFileSync('pg_ctl',['-D',`${directory}/data`,'-l',`${directory}/pg.log`,'-o',`-k ${directory} -h ''`,'-w','start'],{stdio:'pipe'});
    pool=new pg.Pool({host:directory,user:userInfo().username,database:'postgres'});
    await pool.query(`CREATE SCHEMA auth; CREATE SCHEMA users; CREATE SCHEMA groups; CREATE SCHEMA media; CREATE SCHEMA itinerary;
      CREATE TABLE auth.users(id uuid PRIMARY KEY,status text);
      CREATE TABLE users.profiles(user_id uuid PRIMARY KEY,username text,display_name text,is_verified boolean DEFAULT false,deleted_at timestamp,profile_photo_asset_id uuid);
      CREATE TABLE users.connections(id uuid PRIMARY KEY,user_low_id uuid,user_high_id uuid,connected_at timestamp,UNIQUE(user_low_id,user_high_id));
      CREATE TABLE users.blocked_users(user_id uuid,blocked_user_id uuid);
      CREATE TABLE groups.groups(id uuid PRIMARY KEY,status text DEFAULT 'ACTIVE',deleted_at timestamp,itinerary_id uuid);
      CREATE TABLE groups.group_members(group_id uuid,user_id uuid,status text,role text,UNIQUE(group_id,user_id));
      CREATE TABLE groups.group_invitations(id uuid PRIMARY KEY,group_id uuid,invited_user_id uuid,invited_by uuid,status text,expires_at timestamp,created_at timestamp);
      CREATE TABLE itinerary.itineraries(id uuid PRIMARY KEY,deleted_at timestamp);
      CREATE TABLE media.assets(id uuid PRIMARY KEY,storage_key text,storage_provider text,is_public boolean,mime_type text,deleted_at timestamp);`);
  },30000);
  afterAll(async()=>{await pool?.end();if(directory){try{execFileSync('pg_ctl',['-D',`${directory}/data`,'-m','fast','-w','stop'],{stdio:'pipe'});}finally{rmSync(directory,{recursive:true,force:true});}}});
  beforeEach(async()=>{
    await pool.query('TRUNCATE auth.users,users.profiles,users.connections,users.blocked_users,groups.groups,groups.group_members,groups.group_invitations,itinerary.itineraries,media.assets');
    admin=randomUUID();group=randomUUID();otherGroup=randomUUID();
    await pool.query('INSERT INTO groups.groups(id) VALUES($1),($2)',[group,otherGroup]);
    await pool.query("INSERT INTO groups.group_members VALUES($1,$2,'ACTIVE','ADMIN')",[group,admin]);
  });
  test('requires auth and valid IDs/cursors',async()=>{
    expect((await request(app).get(`/api/v1/groups/${group}/invite-candidates`)).status).toBe(401);
    expect((await api('',admin,'invalid')).status).toBe(400);
    expect((await api('?cursor=invalid')).status).toBe(400);
  });
  test('empty authorized list is 200; outsiders, members and removed admins get 404',async()=>{
    expect((await api()).body.data).toMatchObject({groupId:group,candidates:[],pagination:{hasMore:false,nextCursor:null}});
    expect((await api('',randomUUID())).status).toBe(404);
    await pool.query("UPDATE groups.group_members SET role='MEMBER'");
    expect((await api()).status).toBe(404);
    await pool.query("UPDATE groups.group_members SET role='ADMIN',status='REMOVED'");
    expect((await api()).status).toBe(404);
  });
  test('hides inactive/deleted groups and deleted linked itineraries',async()=>{
    await pool.query("UPDATE groups.groups SET status='DELETED' WHERE id=$1",[group]);
    expect((await api()).status).toBe(404);
    await pool.query("UPDATE groups.groups SET status='ACTIVE',deleted_at=now() WHERE id=$1",[group]);
    expect((await api()).status).toBe(404);
    const itinerary=randomUUID();await pool.query('INSERT INTO itinerary.itineraries VALUES($1,now())',[itinerary]);
    await pool.query('UPDATE groups.groups SET deleted_at=NULL,itinerary_id=$2 WHERE id=$1',[group,itinerary]);
    expect((await api()).status).toBe(404);
    await pool.query('UPDATE itinerary.itineraries SET deleted_at=NULL');
    expect((await api()).status).toBe(200);
  });
  test('reports invite/member status, group-wide pending invites, and member precedence',async()=>{
    const fresh=await person(),pending=await person(),member=await person();
    const invitationId=await invite(pending);
    await pool.query('UPDATE groups.group_invitations SET invited_by=$1 WHERE id=$2',[randomUUID(),invitationId]);
    await pool.query("INSERT INTO groups.group_members VALUES($1,$2,'ACTIVE','MEMBER')",[group,member]);
    await invite(member);
    const r=await api();expect(r.status).toBe(200);
    const byId=new Map(r.body.data.candidates.map(c=>[c.userId,c]));
    expect(byId.get(fresh)).toMatchObject({inviteStatus:'INVITE',canInvite:true,invitation:null});
    expect(byId.get(pending)).toMatchObject({inviteStatus:'INVITATION_SENT',canInvite:false,invitation:{id:invitationId,status:'PENDING'}});
    expect(byId.get(member)).toMatchObject({inviteStatus:'ALREADY_MEMBER',canInvite:false,invitation:null});
  });
  test('expired/declined/cancelled/accepted invites and removed membership allow reinvite; other group invites do not leak',async()=>{
    for(const status of ['DECLINED','CANCELLED','ACCEPTED','EXPIRED'])await invite(await person(),status);
    await invite(await person(),'PENDING',true);
    await invite(await person(),'PENDING',false,otherGroup);
    const removed=await person();await pool.query("INSERT INTO groups.group_members VALUES($1,$2,'REMOVED','MEMBER')",[group,removed]);
    const r=await api();expect(r.body.data.candidates).toHaveLength(7);
    expect(r.body.data.candidates.every(c=>c.inviteStatus==='INVITE'&&c.canInvite&&c.invitation===null)).toBe(true);
    expect((await pool.query("SELECT count(*)::int AS n FROM groups.group_invitations WHERE status='PENDING'")).rows[0].n).toBe(2);
  });
  test('excludes nonconnections, blocked either direction, inactive and deleted users',async()=>{
    const good=await person();await person({connected:false});await person({status:'SUSPENDED'});await person({deleted:true});
    const blocked=await person(),reverse=await person();
    await pool.query('INSERT INTO users.blocked_users VALUES($1,$2),($3,$1)',[admin,blocked,reverse]);
    const r=await api();expect(r.body.data.candidates.map(c=>c.userId)).toEqual([good]);
  });
  test('paginates equal microsecond timestamps without duplicates or lost records',async()=>{
    for(let i=0;i<5;i++)await person();
    const seen=[];let cursor=null;
    do{const r=await api('?limit=2'+(cursor?'&cursor='+encodeURIComponent(cursor):''));expect(r.status).toBe(200);
      seen.push(...r.body.data.candidates.map(c=>c.userId));cursor=r.body.data.pagination.nextCursor;
    }while(cursor);
    expect(seen).toHaveLength(5);expect(new Set(seen).size).toBe(5);
  });
  test('maps profile image safely and excludes deleted images',async()=>{
    const user=await person(),asset=randomUUID();
    await pool.query("INSERT INTO media.assets VALUES($1,'profiles/test.png','local',false,'image/png',NULL)",[asset]);
    await pool.query('UPDATE users.profiles SET profile_photo_asset_id=$1 WHERE user_id=$2',[asset,user]);
    expect((await api()).body.data.candidates[0].profilePhoto).toMatchObject({assetId:asset,url:`/api/v1/media/assets/${asset}/content`});
    await pool.query('UPDATE media.assets SET deleted_at=now()');
    expect((await api()).body.data.candidates[0].profilePhoto).toBeNull();
  });
});
