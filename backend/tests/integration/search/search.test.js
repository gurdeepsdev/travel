import { jest } from '@jest/globals';
import pg from 'pg';
import { execFileSync } from 'node:child_process';
import { mkdtempSync,readFileSync,rmSync } from 'node:fs';
import { userInfo } from 'node:os';
let pool,directory,started=false;
jest.unstable_mockModule('../../../src/database/database-manager.js',()=>({default:{query:(...args)=>pool.query(...args)}}));
const hydrate=jest.fn(async({postIds})=>postIds.map(id=>({id,existingPostCard:true})));
jest.unstable_mockModule('../../../src/modules/users/repositories/posts.repository.js',()=>({default:{getPostsByIds:hydrate}}));
const {searchFeed,searchChat}=await import('../../../src/modules/search/search.service.js');
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const feed=(q,type='posts',rest={})=>searchFeed(id(1),{q,type,limit:20,...rest});
const chat=(q,scope='messages',rest={})=>searchChat(id(1),{q,scope,archived:false,limit:20,...rest});
const migration=readFileSync(new URL('../../../src/database/migrations/098_feed_chat_search_indexes.sql',import.meta.url),'utf8');
(process.env.RUN_SEARCH_DB_TESTS==='1'?describe:describe.skip)('Search isolated PostgreSQL privacy and pagination',()=>{
  beforeAll(async()=>{
    directory=mkdtempSync('/tmp/artictern-search-');
    execFileSync('initdb',['-D',`${directory}/data`,'--auth=trust','--no-locale','--encoding=UTF8'],{stdio:'pipe'});
    execFileSync('pg_ctl',['-D',`${directory}/data`,'-l',`${directory}/pg.log`,'-o',`-k ${directory} -h ''`,'-w','start'],{stdio:'pipe'});started=true;
    pool=new pg.Pool({host:directory,user:userInfo().username,database:'postgres'});
    await pool.query(`CREATE SCHEMA auth;CREATE SCHEMA users;CREATE SCHEMA poi;CREATE SCHEMA media;CREATE SCHEMA explore;CREATE SCHEMA chat;CREATE SCHEMA groups;CREATE SCHEMA community;
      CREATE TABLE auth.users(id uuid PRIMARY KEY,status text);
      CREATE TABLE media.assets(id uuid PRIMARY KEY,mime_type text,is_public boolean,deleted_at timestamp);
      CREATE TABLE users.profiles(user_id uuid PRIMARY KEY,username text,display_name text,is_verified boolean DEFAULT false,is_private boolean DEFAULT false,profile_photo_asset_id uuid,deleted_at timestamp,created_at timestamp DEFAULT '2026-12-08 10:00:00.123456');
      CREATE TABLE users.connections(user_low_id uuid,user_high_id uuid);
      CREATE TABLE users.blocked_users(user_id uuid,blocked_user_id uuid);
      CREATE TABLE poi.countries(id uuid PRIMARY KEY,name text,code text,is_active boolean DEFAULT true);
      CREATE TABLE poi.cities(id uuid PRIMARY KEY,country_id uuid,name text,official_name text,latitude float8,longitude float8,icon_asset_id uuid,is_active boolean DEFAULT true,created_at timestamp DEFAULT '2026-12-08',provider text,provider_id text);
      CREATE TABLE poi.places(id uuid PRIMARY KEY,city_id uuid,country_id uuid,name text,latitude float8,longitude float8,media_id uuid,is_closed boolean DEFAULT false,created_at timestamp DEFAULT '2026-12-08');
      CREATE TABLE explore.posts(id uuid PRIMARY KEY,user_id uuid,caption text,visibility text,place_id uuid,city_id uuid,deleted_at timestamp,created_at timestamp DEFAULT '2026-12-08 10:00:00.123456');
      CREATE TABLE groups.groups(id uuid PRIMARY KEY,name text,status text,deleted_at timestamp,cover_asset_id uuid);
      CREATE TABLE groups.group_members(group_id uuid,user_id uuid,status text);
      CREATE TABLE community.communities(id uuid PRIMARY KEY,name text,deleted_at timestamp,icon_asset_id uuid);
      CREATE TABLE community.community_members(community_id uuid,user_id uuid,status text,role text);
      CREATE TABLE community.community_bans(community_id uuid,banned_user_id uuid);
      CREATE TABLE chat.conversations(id uuid PRIMARY KEY,conversation_type text,group_id uuid,community_id uuid,request_status text DEFAULT 'ACCEPTED',requested_by uuid,event_sequence bigint DEFAULT 0,created_at timestamp DEFAULT '2026-12-08',updated_at timestamp DEFAULT '2026-12-08',deleted_at timestamp);
      CREATE TABLE chat.conversation_participants(conversation_id uuid,user_id uuid,left_at timestamp);
      CREATE TABLE chat.conversation_settings(conversation_id uuid,user_id uuid,is_archived boolean,is_muted boolean,last_read_at timestamp,last_read_id uuid);
      CREATE TABLE chat.chat_messages(id uuid PRIMARY KEY,conversation_id uuid,sent_by uuid,message_content text,message_type text DEFAULT 'TEXT',deleted_at timestamp,created_at timestamp DEFAULT '2026-12-08 11:00:00.123456');
      CREATE TABLE chat.hidden_messages(message_id uuid,user_id uuid);
      CREATE TABLE chat.message_receipts(message_id uuid,user_id uuid,read_at timestamp);`);
    const accessSource=readFileSync(new URL('../../../src/database/migrations/086_community_management.sql',import.meta.url),'utf8');
    await pool.query(accessSource.match(/CREATE OR REPLACE FUNCTION chat\.accessible_conversations[\s\S]*?\$\$;/)[0]);
    await pool.query(migration);await pool.query(migration);
  },30000);
  afterAll(async()=>{await pool?.end();if(started)execFileSync('pg_ctl',['-D',`${directory}/data`,'-m','immediate','-w','stop'],{stdio:'pipe'});if(directory)rmSync(directory,{recursive:true,force:true});});
  beforeEach(async()=>{
    await pool.query(`TRUNCATE auth.users,users.profiles,users.connections,users.blocked_users,poi.countries,poi.cities,poi.places,media.assets,explore.posts,groups.groups,groups.group_members,community.communities,community.community_members,community.community_bans,chat.conversations,chat.conversation_participants,chat.conversation_settings,chat.chat_messages,chat.hidden_messages,chat.message_receipts`);
    for(let n=1;n<=6;n++){
      await pool.query('INSERT INTO auth.users VALUES($1,$2)',[id(n),n===5?'INACTIVE':'ACTIVE']);
      await pool.query('INSERT INTO users.profiles(user_id,username,display_name,is_private,deleted_at) VALUES($1,$2,$3,$4,$5)',[id(n),`user${n}`,n===2?'Guri':n===3?'Sparsh':`Person ${n}`,n===2,n===6?'2026-01-01':null]);
    }
    await pool.query('INSERT INTO users.connections VALUES($1,$2)',[id(1),id(2)]);
    await pool.query('INSERT INTO users.blocked_users VALUES($1,$2)',[id(4),id(1)]);
    await pool.query("INSERT INTO poi.countries VALUES($1,'India','IN',true)",[id(20)]);
    for(const [n,name]of [[10,'Delhi'],[11,'Agra']])await pool.query('INSERT INTO poi.cities(id,country_id,name,official_name) VALUES($1,$2,$3,$3)',[id(n),id(20),name]);
    await pool.query("INSERT INTO poi.places(id,city_id,country_id,name) VALUES($1,$2,$3,'Taj Mahal')",[id(30),id(11),id(20)]);
    for(const [n,user,visibility]of [[100,2,'PRIVATE'],[101,3,'PRIVATE'],[102,3,'PUBLIC'],[103,4,'PUBLIC'],[104,5,'PUBLIC'],[105,6,'PUBLIC'],[106,1,'PRIVATE']])await pool.query("INSERT INTO explore.posts(id,user_id,caption,visibility,place_id) VALUES($1,$2,'Agra holiday', $3,$4)",[id(n),id(user),visibility,id(30)]);
    for(const [n,type]of [[200,'direct'],[201,'direct'],[202,'group'],[203,'group'],[204,'community'],[205,'community'],[206,'community'],[207,'direct'],[208,'direct']]){
      await pool.query('INSERT INTO chat.conversations(id,conversation_type,group_id,community_id,request_status) VALUES($1,$2,$3,$4,$5)',[id(n),type,type==='group'?id(n):null,type==='community'?id(n):null,n===208?'PENDING':'ACCEPTED']);
      if(type==='direct'){
        await pool.query('INSERT INTO chat.conversation_participants VALUES($1,$2,null),($1,$3,null)',[id(n),id(n===207?3:1),id(n===201?4:2)]);
      }else if(type==='group'){
        await pool.query("INSERT INTO groups.groups VALUES($1,'Meeting group','ACTIVE',null,null)",[id(n)]);
        await pool.query('INSERT INTO groups.group_members VALUES($1,$2,$3)',[id(n),id(1),n===203?'REMOVED':'ACTIVE']);
      }else{
        await pool.query("INSERT INTO community.communities VALUES($1,'Meeting community',null,null)",[id(n)]);
        await pool.query("INSERT INTO community.community_members VALUES($1,$2,'ACTIVE',$3)",[id(n),id(1),n===205?'ADMIN':'MEMBER']);
        if(n===206)await pool.query('INSERT INTO community.community_bans VALUES($1,$2)',[id(n),id(1)]);
      }
      await pool.query("INSERT INTO chat.chat_messages(id,conversation_id,sent_by,message_content) VALUES($1,$2,$3,'Meeting schedule tomorrow')",[id(n+100),id(n),id(2)]);
    }
    hydrate.mockClear();
  });
  test('posts obey visibility, profile privacy, either-direction blocks, active users and deleted profiles',async()=>{
    const r=await feed('agra');
    expect(new Set(r.results.map(x=>x.id))).toEqual(new Set([id(100),id(102),id(106)]));
    expect(hydrate).toHaveBeenCalledWith({postIds:expect.any(Array),viewerUserId:id(1)});
    await pool.query('UPDATE users.profiles SET is_private=true WHERE user_id=$1',[id(3)]);
    // PUBLIC is the existing feed visibility source of truth, even if profile flag differs.
    expect((await feed('agra')).results.map(x=>x.id)).toContain(id(102));
    await pool.query('DELETE FROM users.connections');
    expect((await feed('agra')).results.map(x=>x.id)).not.toContain(id(100));
  });
  test('posts match author, city and attraction names without exposing forbidden posts',async()=>{
    for(const q of ['guri','taj mahal','AgRa'])expect((await feed(q)).results.map(x=>x.id)).toContain(id(100));
    await pool.query('UPDATE explore.posts SET deleted_at=now() WHERE id=$1',[id(100)]);
    expect((await feed('guri')).results).toEqual([]);
  });
  test('user exact/prefix/partial/fuzzy matches return only identity fields and exclude blocked/inactive/deleted',async()=>{
    for(const q of ['GURI','gu','uri','gurr'])expect((await feed(q,'users')).results.map(x=>x.userId)).toContain(id(2));
    expect((await feed('person','users')).results.map(x=>x.userId)).toEqual([id(1)]);
    expect((await feed('guri','users')).results[0]).toMatchObject({userId:id(2),displayName:'Guri',profilePhoto:null});
  });
  test('cities/places preserve nullable images/coordinates and exclude inactive/closed content',async()=>{
    expect((await feed('india','cities')).results).toHaveLength(2);
    expect((await feed('taj','places')).results[0]).toMatchObject({id:id(30),latitude:null,image:null});
    await pool.query('UPDATE poi.places SET is_closed=true');expect((await feed('taj','places')).results).toEqual([]);
    await pool.query('UPDATE poi.countries SET is_active=false');expect((await feed('india','cities')).results).toEqual([]);
  });
  test('city results return the stored Google city Place ID without replacing internal IDs or nullable fields',async()=>{
    await pool.query("UPDATE poi.cities SET provider='GOOGLE_PLACES',provider_id='ChIJ-search-delhi' WHERE id=$1",[id(10)]);
    const result=(await feed('delhi','cities')).results[0];
    expect(result).toMatchObject({id:id(10),name:'Delhi',googleCityPlaceId:'ChIJ-search-delhi',officialName:'Delhi',latitude:null,longitude:null,image:null,country:{id:id(20),name:'India',code:'IN'}});
    expect(result.id).not.toBe(result.googleCityPlaceId);
  });
  test('place results carry their actual parent city Google Place ID, not the attraction UUID or another city match',async()=>{
    await pool.query("UPDATE poi.cities SET provider='GOOGLE_PLACES',provider_id=CASE WHEN id=$1 THEN 'ChIJ-search-delhi' ELSE 'ChIJ-search-agra' END",[id(10)]);
    const place=(await feed('taj','places')).results[0];
    expect(place).toMatchObject({id:id(30),name:'Taj Mahal',city:{id:id(11),name:'Agra',googleCityPlaceId:'ChIJ-search-agra'}});
    expect(place.city.googleCityPlaceId).not.toBe(place.id);expect(place.city.googleCityPlaceId).not.toBe('ChIJ-search-delhi');
    expect(place.googleCityPlaceId).toBeUndefined();
  });
  test.each([
    [null,null,null],['GOOGLE_PLACES',null,null],['GOOGLE_PLACES','   ',null],
    ['INTERNAL','not-a-google-id',null],['OTHER','ChIJ-not-google-provider',null],
    ['GOOGLE_PLACES',' ChIJ-trimmed-city ','ChIJ-trimmed-city'],
  ])('Google city Place ID is provider-aware and explicitly nullable (%s / %s)',async(provider,providerId,expected)=>{
    await pool.query('UPDATE poi.cities SET provider=$1,provider_id=$2',[provider,providerId]);
    const cities=(await feed('india','cities')).results,places=(await feed('taj','places')).results;
    expect(cities).toHaveLength(2);expect(places).toHaveLength(1);
    expect(cities.every(city=>Object.hasOwn(city,'googleCityPlaceId')&&city.googleCityPlaceId===expected)).toBe(true);
    expect(places[0].city.googleCityPlaceId).toBe(expected);
  });
  test('provider identifiers do not affect ranking, pagination, filters or mutate city/place data',async()=>{
    const before=(await feed('india','cities')).results.map(city=>city.id);
    await pool.query("UPDATE poi.cities SET provider='GOOGLE_PLACES',provider_id='ChIJ-'||id::text");
    const snapshot=async()=>Promise.all(['poi.cities','poi.places','auth.users','users.connections','users.blocked_users'].map(async table=>(await pool.query(`SELECT * FROM ${table} ORDER BY 1`)).rows));
    const saved=await snapshot(),seen=[];let cursor;
    do{const page=await feed('india','cities',{limit:1,...(cursor?{cursor}:{})});seen.push(...page.results.map(city=>city.id));expect(page.results[0].googleCityPlaceId).toBe('ChIJ-'+page.results[0].id);cursor=page.pagination.nextCursor;}while(cursor);
    expect(seen).toEqual(before);await feed('taj','places');expect(await snapshot()).toEqual(saved);
  });
  test('message access excludes outsiders, removed/banned members, blocked DMs and pending requests',async()=>{
    expect(new Set((await chat('meeting')).results.map(x=>x.conversationId))).toEqual(new Set([id(200),id(202),id(204),id(205)]));
    await expect(chat('meeting','messages',{conversationId:id(203)})).rejects.toMatchObject({statusCode:404});
    expect((await chat('meeting','messages',{conversationId:id(204)})).results).toHaveLength(1);
    expect((await chat('meeting','conversations')).results.find(x=>x.id===id(204)).canSend).toBe(false);
    expect((await chat('meeting','conversations')).results.find(x=>x.id===id(205)).canSend).toBe(true);
  });
  test('deleted, hidden/cleared, SYSTEM and blocked-sender messages are excluded only for that viewer',async()=>{
    await pool.query('INSERT INTO chat.hidden_messages VALUES($1,$2)',[id(300),id(1)]);
    await pool.query("UPDATE chat.chat_messages SET deleted_at=now() WHERE id=$1",[id(302)]);
    await pool.query("UPDATE chat.chat_messages SET message_type='SYSTEM' WHERE id=$1",[id(304)]);
    await pool.query('UPDATE chat.chat_messages SET sent_by=$1 WHERE id=$2',[id(4),id(305)]);
    expect((await chat('meeting')).results).toEqual([]);
    const other=await searchChat(id(2),{q:'meeting',scope:'messages',archived:false,limit:20,conversationId:id(200)});
    expect(other.results).toHaveLength(1);
    await pool.query("INSERT INTO chat.chat_messages(id,conversation_id,sent_by,message_content) VALUES($1,$2,$3,'New meeting')",[id(400),id(200),id(2)]);
    expect((await chat('meeting')).results.map(x=>x.id)).toEqual([id(400)]);
  });
  test('archived filtering, direct peer name, conversation cards and cleared previews',async()=>{
    const r=await chat('guri','conversations');expect(r.results.map(x=>x.id)).toEqual([id(208),id(200)]);
    expect(r.results.find(x=>x.id===id(200))).toMatchObject({name:'Guri',otherUser:{id:id(2)},unreadCount:1,muted:false,archived:false});
    await pool.query('INSERT INTO chat.hidden_messages VALUES($1,$2)',[id(300),id(1)]);
    expect((await chat('guri','conversations')).results.find(x=>x.id===id(200))).toMatchObject({lastMessage:null,unreadCount:0});
    await pool.query('INSERT INTO chat.conversation_settings(conversation_id,user_id,is_archived) VALUES($1,$2,true)',[id(200),id(1)]);
    expect((await chat('meeting','messages')).results.map(x=>x.conversationId)).not.toContain(id(200));
    expect((await chat('guri','conversations',{archived:true})).results.map(x=>x.id)).toEqual([id(200)]);
  });
  test('score/time/UUID pagination is deterministic and cursors are bound to user/query/type/scope',async()=>{
    const first=await feed('agra','posts',{limit:1});expect(first.pagination.hasMore).toBe(true);
    const second=await feed('agra','posts',{limit:1,cursor:first.pagination.nextCursor});
    expect(first.results[0].id).not.toBe(second.results[0].id);
    await expect(feed('delhi','posts',{cursor:first.pagination.nextCursor})).rejects.toMatchObject({statusCode:400});
    await expect(feed('agra','users',{cursor:first.pagination.nextCursor})).rejects.toMatchObject({statusCode:400});
    await expect(searchFeed(id(2),{q:'agra',type:'posts',limit:1,cursor:first.pagination.nextCursor})).rejects.toMatchObject({statusCode:400});
    const a=await chat('meeting','messages',{limit:1});const b=await chat('meeting','messages',{limit:1,cursor:a.pagination.nextCursor});
    expect(a.results[0].id).not.toBe(b.results[0].id);
    await expect(chat('meeting','conversations',{cursor:a.pagination.nextCursor})).rejects.toMatchObject({statusCode:400});
  });
  test('literal wildcards and SQL-looking input never bypass visibility or broaden to all rows',async()=>{
    for(const q of ['%%','__',"' OR 1=1 --"]){expect((await feed(q,'users')).results).toEqual([]);expect((await chat(q)).results).toEqual([]);}
  });
  test('search never writes receipts, membership or settings and revocation applies on next page',async()=>{
    const before=(await pool.query('SELECT count(*) FROM chat.message_receipts')).rows;
    const first=await chat('meeting','messages',{limit:1});
    await pool.query("UPDATE community.community_members SET status='REMOVED' WHERE community_id=$1 AND user_id=$2",[id(204),id(1)]);
    expect((await chat('meeting','messages',{cursor:first.pagination.nextCursor})).results.map(x=>x.conversationId)).not.toContain(id(204));
    expect((await pool.query('SELECT count(*) FROM chat.message_receipts')).rows).toEqual(before);
    expect((await pool.query('SELECT * FROM chat.conversation_settings')).rows).toEqual([]);
  });
  test('message snippets contain the matched portion rather than only the first characters',async()=>{
    await pool.query('UPDATE chat.chat_messages SET message_content=$1 WHERE id=$2',[('Intro words '.repeat(60))+'meeting agenda for tomorrow',id(300)]);
    const result=await chat('agenda','messages',{conversationId:id(200)});
    expect(result.results[0].snippet).toContain('agenda');
    expect(result.results[0].sender).toMatchObject({id:id(2),displayName:'Guri',profilePhoto:null});
  });
  test('exact user matches rank ahead of prefixes and partial matches',async()=>{
    await pool.query("UPDATE users.profiles SET display_name='Guri Trip' WHERE user_id=$1",[id(3)]);
    expect((await feed('guri','users')).results.map(x=>x.userId)).toEqual([id(2),id(3)]);
  });
});
