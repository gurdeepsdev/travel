import { jest } from '@jest/globals';
import pg from 'pg';
import express from 'express';
import request from 'supertest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync,readFileSync,rmSync } from 'node:fs';
import { userInfo } from 'node:os';
import { randomUUID } from 'node:crypto';

let directory,pool,user,other,actor,session,failJournal=false,migrationPreserved;
const db={query:(...args)=>pool.query(...args),transaction:async fn=>{
  const client=await pool.connect();
  try{await client.query('BEGIN');const result=await fn({query:(sql,args)=>{
    if(failJournal&&sql.includes('INSERT INTO notification.event_outbox'))throw Error('journal unavailable');
    return client.query(sql,args);
  }});await client.query('COMMIT');return result;}catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
}};
jest.unstable_mockModule('../../../src/database/database-manager.js',()=>({default:db}));
jest.unstable_mockModule('../../../src/core/logger/logger.js',()=>({default:{error:jest.fn(),warn:jest.fn()}}));
jest.unstable_mockModule('../../../src/realtime/realtime-server.js',()=>({emitUserEvent:jest.fn()}));
jest.unstable_mockModule('../../../src/middleware/auth.middleware.js',()=>({default:{authenticate:(req,res,next)=>{
  if(req.headers.authorization!=='Bearer test')return res.status(401).json({success:false});
  req.user={id:user};req.session={id:session};next();
}}}));
const {default:repository}=await import('../../../src/modules/notifications/notification.repository.js');
const {default:connections}=await import('../../../src/modules/users/repositories/connections.repository.js');
const {default:postReactions}=await import('../../../src/modules/posts/repositories/post-reactions.repository.js');
const {default:postBeenThere}=await import('../../../src/modules/posts/repositories/post-been-there.repository.js');
const {default:postReposts}=await import('../../../src/modules/posts/repositories/post-reposts.repository.js');
const {default:commentLikes}=await import('../../../src/modules/posts/repositories/comment-likes.repository.js');
const {default:postCreate}=await import('../../../src/modules/posts/repositories/post-create.repository.js');
const {default:expenses}=await import('../../../src/modules/itinerary/itinerary-expenses.repository.js');
const {default:settlements}=await import('../../../src/modules/itinerary/itinerary-expense-settlements.repository.js');
const {notifyExpenseEvent}=await import('../../../src/modules/itinerary/expense-notifications.js');
const {default:postComments}=await import('../../../src/modules/posts/repositories/post-comments.repository.js');
const {createFcmSender}=await import('../../../src/modules/notifications/notification-fcm.service.js');
const {default:router}=await import('../../../src/modules/notifications/notification.routes.js');
const {processNotificationOutbox}=await import('../../../src/realtime/notification-outbox.worker.js');
const {processNotificationPush}=await import('../../../src/realtime/notification-push.worker.js');
const app=express();app.use(express.json());app.use('/api/v1/notifications',router);
app.use((error,_req,res,_next)=>{void _next;return res.status(error.statusCode??500).json({code:error.code??'INTERNAL',message:error.message});});
const input=(extra={})=>({userId:user,actorId:actor,eventKey:randomUUID(),type:'POST_COMMENT_RECEIVED',title:'New comment',body:'Someone commented on your post.',target:{type:'POST',id:randomUUID()},...extra});
const create=value=>db.transaction(client=>repository.createInTransaction(client,value??input()));
const api=(method,path='')=>request(app)[method](`/api/v1/notifications${path}`).set('Authorization','Bearer test');

(process.env.RUN_NOTIFICATION_DB_TESTS==='1'?describe:describe.skip)('notification foundation on isolated PostgreSQL',()=>{
  beforeAll(async()=>{
    directory=mkdtempSync('/tmp/artictern-notifications-');
    execFileSync('initdb',['-D',`${directory}/data`,'--auth=trust','--no-locale','--encoding=UTF8'],{stdio:'pipe'});
    execFileSync('pg_ctl',['-D',`${directory}/data`,'-l',`${directory}/pg.log`,'-o',`-k ${directory} -h ''`,'-w','start'],{stdio:'pipe'});
    pool=new pg.Pool({host:directory,user:userInfo().username,database:'postgres'});
    await pool.query(`CREATE SCHEMA auth;CREATE SCHEMA chat;CREATE SCHEMA users;
      CREATE TABLE auth.users(id uuid PRIMARY KEY,status text NOT NULL);
      CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,expires_at timestamp NOT NULL);
      CREATE TABLE users.blocked_users(user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,blocked_user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE)`);
    const chatMigration=readFileSync(new URL('../../../src/database/migrations/077_chat_inbox_notifications.sql',import.meta.url),'utf8');
    await pool.query(chatMigration.slice(chatMigration.indexOf('CREATE TABLE chat.push_devices ('),chatMigration.indexOf('CREATE TABLE chat.push_outbox (')));
    await pool.query(readFileSync(new URL('../../../src/database/migrations/093_notification_foundation.sql',import.meta.url),'utf8'));
    await pool.query(`CREATE SCHEMA media;
      CREATE TABLE media.assets(id uuid PRIMARY KEY, storage_provider text, bucket text, storage_key text, mime_type text, is_public boolean, deleted_at timestamp);
      CREATE TABLE users.profiles(user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
        username text, display_name text, is_verified boolean DEFAULT false, is_private boolean DEFAULT false,
        profile_photo_asset_id uuid, deleted_at timestamp);
      CREATE FUNCTION public.set_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at=CURRENT_TIMESTAMP; RETURN NEW; END $$;`);
    await pool.query(readFileSync(new URL('../../../src/database/migrations/051_create_user_connections.sql',import.meta.url),'utf8'));
    await pool.query(`CREATE SCHEMA explore;
      CREATE TABLE explore.posts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,deleted_at timestamp,comment_count int NOT NULL DEFAULT 0,updated_at timestamp DEFAULT now(),
        caption text,post_type text DEFAULT 'POST',visibility text DEFAULT 'PUBLIC',place_id uuid,city_id uuid,share_count int DEFAULT 0);
      CREATE TABLE explore.post_been_there(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),post_id uuid REFERENCES explore.posts ON DELETE CASCADE,
        user_id uuid REFERENCES auth.users ON DELETE CASCADE,created_at timestamp DEFAULT clock_timestamp(),UNIQUE(post_id,user_id));
      CREATE TABLE explore.post_reshare(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),post_id uuid REFERENCES explore.posts ON DELETE CASCADE,
        user_id uuid REFERENCES auth.users ON DELETE CASCADE,shared_post_id uuid REFERENCES explore.posts ON DELETE CASCADE,caption text,created_at timestamp DEFAULT clock_timestamp(),UNIQUE(user_id,shared_post_id));
      CREATE TABLE explore.post_tagged_users(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),post_id uuid REFERENCES explore.posts ON DELETE CASCADE,
        tagged_user_id uuid REFERENCES auth.users ON DELETE CASCADE,tagged_by uuid,created_at timestamp DEFAULT clock_timestamp());
      CREATE TABLE explore.comments(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),post_id uuid REFERENCES explore.posts(id) ON DELETE CASCADE,
        user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,comment varchar(250),parent_comment_id uuid REFERENCES explore.comments(id) ON DELETE CASCADE,
        like_count bigint DEFAULT 0,created_at timestamp DEFAULT clock_timestamp(),updated_at timestamp DEFAULT clock_timestamp());
      CREATE TABLE explore.post_likes(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),post_id uuid REFERENCES explore.posts(id) ON DELETE CASCADE,
        user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,reaction_type varchar NOT NULL,
        created_at timestamp DEFAULT clock_timestamp(),updated_at timestamp DEFAULT clock_timestamp(),UNIQUE(post_id,user_id));`);
    await pool.query(`CREATE TABLE explore.comment_likes(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),comment_id uuid REFERENCES explore.comments ON DELETE CASCADE,
      user_id uuid REFERENCES auth.users ON DELETE CASCADE,created_at timestamp DEFAULT clock_timestamp(),UNIQUE(comment_id,user_id));`);
    await pool.query(`CREATE SCHEMA itinerary;CREATE SCHEMA trip;
      CREATE TABLE itinerary.itineraries(id uuid PRIMARY KEY,deleted_at timestamp);
      CREATE TABLE trip.trips(id uuid PRIMARY KEY,itinerary_id uuid REFERENCES itinerary.itineraries ON DELETE CASCADE);
      CREATE TABLE trip.trip_participants(trip_id uuid REFERENCES trip.trips ON DELETE CASCADE,user_id uuid REFERENCES auth.users ON DELETE CASCADE,status text);
      CREATE TABLE trip.trip_expenses(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),trip_id uuid REFERENCES trip.trips ON DELETE CASCADE,
        paid_by uuid REFERENCES auth.users ON DELETE CASCADE,created_by uuid REFERENCES auth.users ON DELETE CASCADE,expense_category text,
        title text,description text,amount numeric(14,2),currency_code text,payment_method text,expense_date date,receipt_asset_id uuid,
        location_name text,split_type text,deleted_at timestamp,created_at timestamp DEFAULT now(),updated_at timestamp DEFAULT now());
      CREATE TABLE trip.trip_expense_splits(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),expense_id uuid REFERENCES trip.trip_expenses ON DELETE CASCADE,
        user_id uuid REFERENCES auth.users ON DELETE CASCADE,amount numeric(14,2),percentage numeric(8,4));
      CREATE TABLE trip.trip_expense_settlements(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),trip_id uuid REFERENCES trip.trips ON DELETE CASCADE,
        from_user_id uuid REFERENCES auth.users ON DELETE CASCADE,to_user_id uuid REFERENCES auth.users ON DELETE CASCADE,
        amount numeric(14,2),currency_code text,created_by uuid,status text DEFAULT 'PENDING',resolved_by uuid,resolved_at timestamp,
        created_at timestamp DEFAULT now(),updated_at timestamp DEFAULT now());`);
    await pool.query('CREATE TABLE chat.conversations(id uuid PRIMARY KEY,group_id uuid,community_id uuid)');
    await pool.query(readFileSync(new URL('../../../src/database/migrations/050_create_post_comment_count_trigger.sql',import.meta.url),'utf8'));
    const seededUser=randomUUID(),seededSession=randomUUID(),seededDevice=randomUUID();
    await pool.query("INSERT INTO auth.users VALUES($1,'ACTIVE')",[seededUser]);
    await pool.query("INSERT INTO auth.sessions VALUES($1,$2,CURRENT_TIMESTAMP+INTERVAL '1 day')",[seededSession,seededUser]);
    await pool.query("INSERT INTO chat.push_devices(id,user_id,session_id,platform,token,token_hash) VALUES($1,$2,$3,'android','migration-test-token','migration-test-hash')",[seededDevice,seededUser,seededSession]);
    const snapshot=async()=>{const result={};for(const table of ['auth.users','auth.sessions','chat.push_devices','notification.notifications','notification.preferences','notification.event_outbox'])result[table]=(await pool.query(`SELECT to_jsonb(t) AS value FROM ${table} t`)).rows;return JSON.stringify(result);};
    const beforeMigration=await snapshot();
    await pool.query(readFileSync(new URL('../../../src/database/migrations/094_notification_push_delivery.sql',import.meta.url),'utf8'));
    migrationPreserved=beforeMigration===await snapshot();
    const lifecycleMigration=readFileSync(new URL('../../../src/database/migrations/110_notification_lifecycle.sql',import.meta.url),'utf8');
    await pool.query(lifecycleMigration);await pool.query(lifecycleMigration);
  },30000);
  afterAll(async()=>{await pool?.end();if(directory){try{execFileSync('pg_ctl',['-D',`${directory}/data`,'-m','fast','-w','stop'],{stdio:'pipe'});}finally{rmSync(directory,{recursive:true,force:true});}}});
  beforeEach(async()=>{
    failJournal=false;
    delete process.env.NOTIFICATION_PUSH_ENABLED;
    await pool.query('TRUNCATE auth.users CASCADE');
    await pool.query('TRUNCATE itinerary.itineraries CASCADE');
    [user,other,actor]=[randomUUID(),randomUUID(),randomUUID()];
    for(const id of [user,other,actor])await pool.query("INSERT INTO auth.users VALUES($1,'ACTIVE')",[id]);
    for(const id of [user,other,actor])await pool.query('INSERT INTO users.profiles(user_id,username) VALUES($1::uuid,$2)',[id,id]);
    session=randomUUID();await pool.query("INSERT INTO auth.sessions VALUES($1,$2,CURRENT_TIMESTAMP+INTERVAL '1 day')",[session,user]);
  });
  afterEach(()=>{delete process.env.NOTIFICATION_PUSH_ENABLED;delete process.env.NOTIFICATION_FCM_PROJECT_ID;delete process.env.NOTIFICATION_FCM_CREDENTIALS_FILE;delete process.env.NOTIFICATION_RELAY_URL;delete process.env.NOTIFICATION_RELAY_SECRET;});
  test('migration 094 preserves pre-existing users, sessions, registrations and foundation tables',()=>{expect(migrationPreserved).toBe(true);});
  test('create, list, realtime and mark-read expose consistent current actor and navigation',async()=>{
    await pool.query('UPDATE users.profiles SET username=$2,display_name=$3 WHERE user_id=$1',[actor,'actor_name','Actor Name']);
    const photo=randomUUID();await pool.query("INSERT INTO media.assets(id,storage_provider,storage_key,mime_type,is_public) VALUES($1,'local','photo.png','image/png',true)",[photo]);
    await pool.query('UPDATE users.profiles SET profile_photo_asset_id=$2 WHERE user_id=$1',[actor,photo]);
    const {notification}=await create(input({type:'CONNECTION_REQUEST_RECEIVED',target:{type:'USER',id:actor}}));
    const expected={deepLink:'https://artictern.com/u/actor_name',actor:{userId:actor,username:'actor_name',displayName:'Actor Name',profilePhoto:{assetId:photo,url:`/api/v1/media/assets/${photo}/content`,mimeType:'image/png'}},navigation:{deepLink:'https://artictern.com/u/actor_name',screen:'USER_PROFILE',params:{userId:actor,username:'actor_name'}}};
    expect(notification).toMatchObject(expected);
    expect((await api('get')).body.data.notifications[0]).toMatchObject(expected);
    const emit=jest.fn();await processNotificationOutbox(emit);expect(emit).toHaveBeenCalledWith(user,'notification.created',expect.objectContaining({notification:expect.objectContaining(expected)}));
    expect((await repository.read(user,notification.id)).notification).toMatchObject(expected);
    await pool.query('UPDATE users.profiles SET username=$2 WHERE user_id=$1',[actor,'renamed']);
    expect((await repository.list(user,{limit:20})).notifications[0].deepLink).toBe('https://artictern.com/u/renamed');
    await pool.query('UPDATE users.profiles SET deleted_at=now() WHERE user_id=$1',[actor]);
    const hidden=(await repository.list(user,{limit:20})).notifications[0];expect(hidden.actor).toBeNull();expect(hidden.deepLink).toBeNull();expect(hidden.actorId).toBe(actor);
  });
  test('private or deleted photos and blocked actors do not expose actor photos or profile details',async()=>{
    const photo=randomUUID();await pool.query("INSERT INTO media.assets(id,storage_provider,storage_key,mime_type,is_public) VALUES($1,'local','private.png','image/png',false)",[photo]);
    await pool.query('UPDATE users.profiles SET profile_photo_asset_id=$2 WHERE user_id=$1',[actor,photo]);
    await create();expect((await repository.list(user,{limit:20})).notifications[0].actor.profilePhoto).toBeNull();
    await pool.query('INSERT INTO users.blocked_users VALUES($1,$2)',[user,actor]);
    expect((await repository.list(user,{limit:20})).notifications[0].actor).toBeNull();
  });
  test('conversation notifications hydrate group/community navigation without changing the target',async()=>{
    for(const field of ['group_id','community_id']){
      const conversation=randomUUID(),targetId=randomUUID();
      await pool.query(`INSERT INTO chat.conversations(id,${field}) VALUES($1,$2)`,[conversation,targetId]);
      const {notification}=await create(input({type:'GROUP_MESSAGE_RECEIVED',target:{type:'CONVERSATION',id:conversation}}));
      expect(notification.target).toEqual({type:'CONVERSATION',id:conversation});
      expect(notification.deepLink).toBe(`https://artictern.com/chat/${conversation}`);
      expect(notification.navigation.params.conversationId).toBe(conversation);
    }
  });
  const newPost=async(owner=user)=>{const id=randomUUID();await pool.query('INSERT INTO explore.posts(id,user_id) VALUES($1,$2)',[id,owner]);return id;};
  const react=(postId,userId=actor,reactionType='LOVE')=>postReactions.upsertReactionWithSummary({postId,userId,reactionType});
  const comment=(postId,userId=actor,parentCommentId=null)=>postComments.create({postId,userId,parentCommentId,comment:'Private comment body'});
  test('comment creation emits a comment event with actor name and post/comment navigation, never reaction copy',async()=>{
    await pool.query('UPDATE users.profiles SET display_name=$2 WHERE user_id=$1',[actor,'Sparsh']);
    const post=await newPost(),created=await comment(post);
    expect(created).toMatchObject({post_id:post,user_id:actor,comment:'Private comment body'});
    expect((await postComments.countByPostId(post))).toBe(1);expect((await pool.query('SELECT comment_count FROM explore.posts WHERE id=$1',[post])).rows[0].comment_count).toBe(1);
    const list=(await repository.list(user,{limit:20})).notifications;expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({type:'POST_COMMENT_RECEIVED',title:'New comment',body:'Sparsh commented on your post.',target:{type:'COMMENT',id:created.id},
      navigation:{screen:'POST',deepLink:`https://artictern.com/post/${post}`,params:{postId:post,commentId:created.id}}});
    const emit=jest.fn();await processNotificationOutbox(emit);expect(emit).toHaveBeenCalledWith(user,'notification.created',expect.objectContaining({notification:expect.objectContaining({body:'Sparsh commented on your post.'})}));
    expect(list[0].body).not.toMatch(/reacted|Private comment body/);expect((await repository.list(actor,{limit:20})).notifications).toEqual([]);
  });
  test('reply notifies parent author and distinct post owner with correct wording; overlapping roles produce one reply alert',async()=>{
    const post=await newPost(),parent=await comment(post,other);await pool.query('TRUNCATE notification.notifications CASCADE');
    const created=await comment(post,actor,parent.id),stored=(await pool.query('SELECT * FROM notification.notifications')).rows;
    expect(stored).toHaveLength(2);expect(stored.find(n=>n.user_id===user).type).toBe('POST_COMMENT_RECEIVED');expect(stored.find(n=>n.user_id===other).type).toBe('COMMENT_REPLY_RECEIVED');
    const reply=(await repository.list(other,{limit:20})).notifications[0];expect(reply.body).toContain('replied to your comment.');expect(reply.navigation.params).toEqual({postId:post,commentId:created.id,parentCommentId:parent.id});
    const ownParent=await comment(post,user);await pool.query('TRUNCATE notification.notifications CASCADE');await comment(post,actor,ownParent.id);
    const single=(await pool.query('SELECT * FROM notification.notifications')).rows;expect(single).toHaveLength(1);expect(single[0]).toMatchObject({user_id:user,type:'COMMENT_REPLY_RECEIVED'});
  });
  test('self comments and blocked/inactive/deleted-profile recipients do not receive comment pushes',async()=>{
    const post=await newPost();await comment(post,user);expect((await pool.query('SELECT * FROM notification.notifications')).rows).toHaveLength(0);
    for(const direction of [[user,actor],[actor,user]]){
      await pool.query('INSERT INTO users.blocked_users VALUES($1,$2)',direction);await comment(post);await pool.query('DELETE FROM users.blocked_users');
    }
    await pool.query("UPDATE auth.users SET status='INACTIVE' WHERE id=$1",[user]);await comment(post);await pool.query("UPDATE auth.users SET status='ACTIVE' WHERE id=$1",[user]);
    await pool.query('UPDATE users.profiles SET deleted_at=now() WHERE user_id=$1',[user]);await comment(post);
    expect((await pool.query('SELECT * FROM notification.notifications')).rows).toHaveLength(0);expect((await postComments.countByPostId(post))).toBe(5);
  });
  test('comment notification failure rolls back the comment and count; invalid parent inserts nothing',async()=>{
    const post=await newPost();expect(await comment(post,actor,randomUUID())).toBeNull();failJournal=true;
    await expect(comment(post)).rejects.toThrow('journal unavailable');expect((await postComments.countByPostId(post))).toBe(0);
    expect((await pool.query('SELECT comment_count FROM explore.posts WHERE id=$1',[post])).rows[0].comment_count).toBe(0);
    for(const table of ['notification.notifications','notification.event_outbox','notification.push_outbox'])expect((await pool.query(`SELECT * FROM ${table}`)).rows).toHaveLength(0);
  });
  test('comment push honors preferences and sends actor/action plus exact comment navigation through direct FCM',async()=>{
    process.env.NOTIFICATION_PUSH_ENABLED='true';process.env.NOTIFICATION_FCM_PROJECT_ID='artictern-7a286';process.env.NOTIFICATION_FCM_CREDENTIALS_FILE='/test/unused-key.json';
    await pool.query('UPDATE users.profiles SET display_name=$2 WHERE user_id=$1',[actor,'Sparsh']);
    await pool.query("INSERT INTO chat.push_devices(id,user_id,session_id,platform,token,token_hash) VALUES($1,$2,$3,'android','test-comment-device-token','test-comment-hash')",[randomUUID(),user,session]);
    const post=await newPost(),created=await comment(post),http={post:jest.fn().mockResolvedValue({status:200})},Auth=jest.fn(function(){this.getAccessToken=async()=>'test-oauth';});
    await processNotificationPush(createFcmSender({Auth,http}));expect(http.post).toHaveBeenCalledTimes(1);
    const message=http.post.mock.calls[0][1].message;expect(message.notification).toEqual({title:'New comment',body:'Sparsh commented on your post.'});
    expect(message.data).toMatchObject({type:'POST_COMMENT_RECEIVED',targetType:'COMMENT',targetId:created.id,postId:post,commentId:created.id,navigationScreen:'POST',deepLink:`https://artictern.com/post/${post}`});
    expect(JSON.stringify(message)).not.toContain('Private comment body');
    await repository.updatePreferences(user,[{category:'EXPLORE',inApp:false,push:false}]);await comment(post);
    expect((await repository.list(user,{limit:20})).notifications).toHaveLength(1);expect((await pool.query('SELECT * FROM notification.push_outbox')).rows).toHaveLength(1);
  });
  test('deleted comments or posts suppress delayed comment pushes without changing unread/history policy',async()=>{
    process.env.NOTIFICATION_PUSH_ENABLED='true';process.env.NOTIFICATION_FCM_PROJECT_ID='artictern-7a286';process.env.NOTIFICATION_FCM_CREDENTIALS_FILE='/test/unused-key.json';
    await pool.query("INSERT INTO chat.push_devices(id,user_id,session_id,platform,token,token_hash) VALUES($1,$2,$3,'android','test-comment-device-token','test-comment-hash')",[randomUUID(),user,session]);
    const first=await newPost(),created=await comment(first),second=await newPost();await comment(second);
    await pool.query('DELETE FROM explore.comments WHERE id=$1',[created.id]);await pool.query('UPDATE explore.posts SET deleted_at=now() WHERE id=$1',[second]);
    const send=jest.fn();await processNotificationPush(send);expect(send).not.toHaveBeenCalled();
    expect((await pool.query('SELECT failure_code FROM notification.push_outbox')).rows.map(r=>r.failure_code)).toEqual(['SUPPRESSED','SUPPRESSED']);
    const history=(await repository.list(user,{limit:20})).notifications;expect(history).toHaveLength(2);expect(history.every(n=>n.navigation.deepLink===null)).toBe(true);
  });
  test('new post reaction notifies the owner with a POST target and preserves summary response',async()=>{
    await pool.query('UPDATE users.profiles SET display_name=$2 WHERE user_id=$1',[actor,'Sparsh Tandon']);
    const post=await newPost();const result=await react(post);
    expect(result.reaction).toMatchObject({post_id:post,user_id:actor,reaction_type:'LOVE'});
    expect(result.reaction).not.toHaveProperty('reaction_created');
    expect(result.summaryRows).toEqual([{reaction_type:'LOVE',reaction_count:'1'}]);
    const listed=(await repository.list(user,{limit:20})).notifications;
    expect(listed).toEqual([expect.objectContaining({type:'POST_REACTION_RECEIVED',category:'EXPLORE',actorId:actor,body:'Sparsh Tandon reacted to your post.',target:{type:'POST',id:post}})]);
    const emit=jest.fn();
    await processNotificationOutbox(emit);
    expect(emit).toHaveBeenCalledWith(user,'notification.created',expect.objectContaining({notification:expect.objectContaining({body:'Sparsh Tandon reacted to your post.'})}));
    expect((await repository.unread(user)).unreadCount).toBe(1);
    expect((await repository.read(user,listed[0].id)).notification.body).toBe('Sparsh Tandon reacted to your post.');
    expect((await repository.list(actor,{limit:20})).notifications).toHaveLength(0);
  });
  test('reaction retries and emoji changes do not duplicate notifications; removal does not notify',async()=>{
    const post=await newPost();const first=await react(post);await react(post);const changed=await react(post,actor,'LIKE');
    expect(changed.reaction.id).toBe(first.reaction.id);
    expect(changed.summaryRows).toEqual([{reaction_type:'LIKE',reaction_count:'1'}]);
    await postReactions.deleteReaction({postId:post,userId:actor});
    expect((await pool.query('SELECT * FROM notification.notifications')).rows).toHaveLength(1);
    expect((await pool.query('SELECT * FROM notification.event_outbox')).rows).toHaveLength(1);
    const added=await react(post);expect(added.reaction.id).not.toBe(first.reaction.id);
    expect((await pool.query('SELECT * FROM notification.notifications')).rows).toHaveLength(1);
  });
  test('concurrent same-user reactions notify once and keep one reaction',async()=>{
    const post=await newPost();await Promise.all([react(post),react(post),react(post)]);
    for(const table of ['explore.post_likes','notification.notifications','notification.event_outbox'])expect((await pool.query(`SELECT * FROM ${table}`)).rows).toHaveLength(1);
  });
  test('updating a pre-existing reaction does not backfill notifications or change other reactions',async()=>{
    const post=await newPost();
    await pool.query("INSERT INTO explore.post_likes(post_id,user_id,reaction_type) VALUES($1,$2,'LIKE'),($1,$3,'LOVE')",[post,actor,other]);
    const before=(await pool.query('SELECT * FROM explore.post_likes WHERE user_id=$1',[other])).rows;
    const result=await react(post,actor,'LOVE');
    expect(result.summaryRows).toEqual([{reaction_type:'LOVE',reaction_count:'2'}]);
    expect((await pool.query('SELECT * FROM explore.post_likes WHERE user_id=$1',[other])).rows).toEqual(before);
    expect((await pool.query('SELECT * FROM notification.notifications')).rows).toHaveLength(0);
  });
  test('self reactions, blocked owners and deleted or inactive owners do not receive notifications',async()=>{
    await react(await newPost(),user);
    await pool.query('INSERT INTO users.blocked_users VALUES($1,$2)',[user,actor]);await react(await newPost());
    await pool.query('DELETE FROM users.blocked_users');
    await pool.query("UPDATE auth.users SET status='INACTIVE' WHERE id=$1",[user]);await react(await newPost());
    await pool.query("UPDATE auth.users SET status='ACTIVE' WHERE id=$1",[user]);
    await pool.query('UPDATE users.profiles SET deleted_at=now() WHERE user_id=$1',[user]);await react(await newPost());
    expect((await pool.query('SELECT * FROM notification.notifications')).rows).toHaveLength(0);
  });
  test('notification failure rolls back a new post reaction',async()=>{
    const post=await newPost();failJournal=true;
    await expect(react(post)).rejects.toThrow('journal unavailable');
    for(const table of ['explore.post_likes','notification.notifications','notification.event_outbox'])expect((await pool.query(`SELECT * FROM ${table}`)).rows).toHaveLength(0);
  });
  test('EXPLORE preferences suppress inbox and push without preventing reactions',async()=>{
    process.env.NOTIFICATION_PUSH_ENABLED='true';
    await repository.updatePreferences(user,[{category:'EXPLORE',inApp:false,push:false}]);
    await react(await newPost());
    expect((await pool.query('SELECT * FROM explore.post_likes')).rows).toHaveLength(1);
    expect((await repository.list(user,{limit:20})).notifications).toHaveLength(0);
    expect((await pool.query('SELECT * FROM notification.push_outbox')).rows).toHaveLength(0);
  });
  test.each(['true','false'])('reaction push queue respects enabled=%s with a registered device',async flag=>{
    process.env.NOTIFICATION_PUSH_ENABLED=flag;
    await pool.query("INSERT INTO chat.push_devices(id,user_id,session_id,platform,token,token_hash) VALUES($1,$2,$3,'android','reaction-test-token','reaction-test-hash')",[randomUUID(),user,session]);
    const post=await newPost();await react(post);await react(post);
    expect((await pool.query('SELECT * FROM notification.push_outbox')).rows).toHaveLength(flag==='true'?1:0);
  });
  const sendConnection=()=>connections.sendRequest({senderUserId:actor,receiverUserId:user});
  const respondConnection=(requestId,action='ACCEPT',receiverUserId=user)=>connections.respondToRequest({requestId,action,receiverUserId});
  test('connection send and accept notify the correct recipient once with actor profile targets',async()=>{
    const sent=await sendConnection();
    expect(sent.request_created).toBe(true);
    expect((await sendConnection()).request_created).toBe(false);
    expect((await respondConnection(sent.id)).action_applied).toBe(true);
    expect((await respondConnection(sent.id)).action_applied).toBe(false);
    const rows=(await pool.query('SELECT * FROM notification.notifications ORDER BY created_at,id')).rows;
    expect(rows).toHaveLength(2);
    expect(rows.find(r=>r.type==='CONNECTION_REQUEST_RECEIVED')).toMatchObject({user_id:user,actor_id:actor,category:'CONNECTIONS',target:{type:'USER',id:actor},event_key:`connection-request:${sent.id}:received`});
    expect(rows.find(r=>r.type==='CONNECTION_REQUEST_ACCEPTED')).toMatchObject({user_id:actor,actor_id:user,target:{type:'USER',id:user},event_key:`connection-request:${sent.id}:accepted`});
    expect((await pool.query('SELECT * FROM notification.event_outbox')).rows).toHaveLength(2);
    expect((await pool.query('SELECT * FROM users.connections')).rows).toHaveLength(1);
  });
  test('rejection, unauthorized response, blocked and unavailable targets produce no extra notifications',async()=>{
    const sent=await sendConnection();
    expect(await respondConnection(sent.id,'ACCEPT',other)).toBeNull();
    await respondConnection(sent.id,'REJECT');
    await respondConnection(sent.id,'REJECT');
    expect(await respondConnection(sent.id)).toBeNull();
    await pool.query('INSERT INTO users.blocked_users VALUES($1,$2)',[user,actor]);
    expect((await sendConnection()).request_created).toBeNull();
    await pool.query('DELETE FROM users.blocked_users');
    await pool.query("UPDATE auth.users SET status='INACTIVE' WHERE id=$1",[user]);
    expect((await sendConnection()).request_created).toBeNull();
    expect((await pool.query('SELECT * FROM notification.notifications')).rows).toHaveLength(1);
    expect((await pool.query('SELECT * FROM users.connections')).rows).toHaveLength(0);
  });
  test('notification failure rolls back both request creation and acceptance',async()=>{
    failJournal=true;
    await expect(sendConnection()).rejects.toThrow('journal unavailable');
    expect((await pool.query('SELECT * FROM users.connection_requests')).rows).toHaveLength(0);
    failJournal=false;
    const sent=await sendConnection();
    failJournal=true;
    await expect(respondConnection(sent.id)).rejects.toThrow('journal unavailable');
    expect((await pool.query('SELECT status FROM users.connection_requests')).rows).toEqual([{status:'PENDING'}]);
    expect((await pool.query('SELECT * FROM users.connections')).rows).toHaveLength(0);
    expect((await pool.query('SELECT * FROM notification.notifications')).rows).toHaveLength(1);
  });
  test('connection preferences suppress inbox and push without suppressing the request',async()=>{
    process.env.NOTIFICATION_PUSH_ENABLED='true';
    await repository.updatePreferences(user,[{category:'CONNECTIONS',inApp:false,push:false}]);
    expect((await sendConnection()).request_created).toBe(true);
    expect((await repository.list(user,{limit:20})).notifications).toHaveLength(0);
    expect((await pool.query('SELECT in_app,push FROM notification.notifications')).rows).toEqual([{in_app:false,push:false}]);
    expect((await pool.query('SELECT * FROM notification.event_outbox')).rows).toHaveLength(0);
    expect((await pool.query('SELECT * FROM notification.push_outbox')).rows).toHaveLength(0);
  });
  test('connection push is queued only when enabled and a valid device exists',async()=>{
    process.env.NOTIFICATION_PUSH_ENABLED='true';
    await pool.query("INSERT INTO chat.push_devices(id,user_id,session_id,platform,token,token_hash) VALUES($1,$2,$3,'android','connection-test-token','connection-test-hash')",[randomUUID(),user,session]);
    await sendConnection();
    expect((await pool.query('SELECT * FROM notification.push_outbox')).rows).toHaveLength(1);
  });
  test('disabled push still records connection inbox events despite a registered device',async()=>{
    process.env.NOTIFICATION_PUSH_ENABLED='false';
    await pool.query("INSERT INTO chat.push_devices(id,user_id,session_id,platform,token,token_hash) VALUES($1,$2,$3,'android','connection-test-token','connection-test-hash')",[randomUUID(),user,session]);
    await sendConnection();
    expect((await repository.list(user,{limit:20})).notifications).toHaveLength(1);
    expect((await pool.query('SELECT * FROM notification.push_outbox')).rows).toHaveLength(0);
  });
  test('cancellation does not notify; a genuinely new request gets its own notification',async()=>{
    const sent=await sendConnection();
    await connections.cancelRequest({requestId:sent.id,senderUserId:actor});
    await connections.cancelRequest({requestId:sent.id,senderUserId:actor});
    expect((await pool.query('SELECT * FROM notification.notifications')).rows).toHaveLength(1);
    const resent=await sendConnection();
    expect(resent.id).not.toBe(sent.id);
    expect((await pool.query('SELECT * FROM notification.notifications')).rows).toHaveLength(2);
  });
  test('server producer creates exactly one owned notification and outbox event',async()=>{
    const result=await create();expect(result.created).toBe(true);
    const res=await api('get');expect(res.status).toBe(200);
    expect(res.body.data.notifications).toHaveLength(1);
    expect(res.body.data.notifications[0]).toMatchObject({id:result.notification.id,type:'POST_COMMENT_RECEIVED',category:'EXPLORE',priority:'NORMAL',actorId:actor,readAt:null});
    expect(res.body.data.notifications[0]).not.toHaveProperty('event_key');
    expect((await api('get','/unread-count')).body.data).toEqual({unreadCount:1});
    expect((await repository.list(other,{limit:20})).notifications).toEqual([]);
    expect((await pool.query('SELECT * FROM notification.event_outbox')).rows).toHaveLength(1);
  });
  test('concurrent duplicate delivery creates one notification/event per recipient',async()=>{
    const value=input();const results=await Promise.all(Array.from({length:10},()=>create(value)));
    expect(results.filter(v=>v.created)).toHaveLength(1);
    expect((await pool.query('SELECT * FROM notification.event_outbox')).rows).toHaveLength(1);
    expect((await create({...value,userId:other})).created).toBe(true);
  });
  test('business rollback and journal failure cannot leave a notification behind',async()=>{
    await expect(db.transaction(async client=>{await repository.createInTransaction(client,input());throw Error('business failed');})).rejects.toThrow('business failed');
    failJournal=true;await expect(create()).rejects.toThrow('journal unavailable');
    expect((await pool.query('SELECT * FROM notification.notifications')).rows).toEqual([]);
    expect((await pool.query('SELECT * FROM notification.event_outbox')).rows).toEqual([]);
  });
  test('self, nonexistent and inactive recipients are suppressed',async()=>{
    expect((await create(input({actorId:user}))).created).toBe(false);
    expect((await create(input({userId:randomUUID()}))).created).toBe(false);
    await pool.query("UPDATE auth.users SET status='INACTIVE' WHERE id=$1",[user]);
    expect((await create()).created).toBe(false);
  });
  test('read is owned, idempotent and emits one read-state event',async()=>{
    const {notification}=await create();
    await expect(repository.read(other,notification.id)).rejects.toMatchObject({statusCode:404});
    expect((await api('put',`/${notification.id}/read`)).body.data.updated).toBe(true);
    expect((await api('put',`/${notification.id}/read`)).body.data.updated).toBe(false);
    expect((await api('get','/unread-count')).body.data.unreadCount).toBe(0);
    expect((await api('get','?unreadOnly=true')).body.data.notifications).toEqual([]);
    expect((await pool.query("SELECT * FROM notification.event_outbox WHERE event_type='notification.read'")).rows).toHaveLength(1);
  });
  test('read all affects only caller history, leaving subsequent notifications unread',async()=>{
    await create();await create();await create(input({userId:other}));
    expect((await api('put','/read-all')).body.data.updatedCount).toBe(2);
    expect((await api('put','/read-all')).body.data.updatedCount).toBe(0);
    await create();expect(await repository.unread(user)).toEqual({unreadCount:1});
    expect(await repository.unread(other)).toEqual({unreadCount:1});
  });
  test('read update and event roll back together',async()=>{
    const {notification}=await create();failJournal=true;
    await expect(repository.read(user,notification.id)).rejects.toThrow('journal unavailable');
    await expect(repository.readAll(user)).rejects.toThrow('journal unavailable');
    expect(await repository.unread(user)).toEqual({unreadCount:1});
  });
  test('microsecond cursor order and unread filter do not duplicate rows',async()=>{
    const ids=[];for(let i=0;i<4;i++)ids.push((await create()).notification.id);
    await pool.query("UPDATE notification.notifications SET created_at='2026-10-28 12:00:00.123456+00'");
    const page=await repository.list(user,{limit:2});
    const cursor=JSON.parse(Buffer.from(page.pagination.nextCursor,'base64url').toString());
    expect(cursor.createdAt).toContain('.123456');
    const next=await repository.list(user,{limit:2,cursor:page.pagination.nextCursor});
    expect(new Set([...page.notifications,...next.notifications].map(n=>n.id)).size).toBe(4);
    expect(next.pagination.hasMore).toBe(false);
    await repository.read(user,ids[0]);expect((await repository.list(user,{limit:10,unreadOnly:true})).notifications).toHaveLength(3);
  });
  test('preferences merge partial fields and honor channel-only event policy',async()=>{
    expect((await api('get','/preferences')).body.data.preferences).toHaveLength(10);
    expect((await api('patch','/preferences').send({preferences:[{category:'EXPLORE',push:false}]})).status).toBe(200);
    await repository.updatePreferences(user,[{category:'EXPLORE',inApp:false}]);
    expect((await repository.preferences(user)).preferences.find(p=>p.category==='EXPLORE')).toEqual({category:'EXPLORE',inApp:false,push:false});
    const value=input();await create(value);
    expect((await repository.list(user,{limit:20})).notifications).toEqual([]);
    await repository.updatePreferences(user,[{category:'EXPLORE',inApp:true,push:true}]);
    expect((await create(value)).created).toBe(false);
    await create(input({type:'PLACE_PHOTO_VERIFIED'}));
    expect((await repository.list(user,{limit:20})).notifications).toHaveLength(1);
    expect((await pool.query("SELECT in_app,push FROM notification.notifications WHERE type='PLACE_PHOTO_VERIFIED'")).rows[0]).toEqual({in_app:true,push:true});
    await expect(create(input({type:'CUSTOM_DOCUMENT_REMINDER'}))).rejects.toMatchObject({statusCode:409});
    await expect(create(input({type:'APP_UPDATE_REQUIRED'}))).rejects.toMatchObject({statusCode:409});
  });
  test('outbox emits only to owner, retries transport errors, and suppresses inactive users',async()=>{
    const {notification}=await create();const emit=jest.fn().mockRejectedValueOnce(Error('offline'));
    await processNotificationOutbox(emit);
    expect((await pool.query('SELECT attempts,completed_at FROM notification.event_outbox')).rows[0]).toMatchObject({attempts:1,completed_at:null});
    await pool.query('UPDATE notification.event_outbox SET next_attempt_at=clock_timestamp()');
    emit.mockResolvedValue(undefined);await processNotificationOutbox(emit);
    expect(emit).toHaveBeenLastCalledWith(user,'notification.created',expect.objectContaining({eventId:expect.any(String),notification:expect.objectContaining({id:notification.id})}));
    await processNotificationOutbox(emit);expect(emit).toHaveBeenCalledTimes(2);
    await repository.read(user,notification.id);await processNotificationOutbox(emit);
    expect(emit).toHaveBeenLastCalledWith(user,'notification.read',expect.objectContaining({notificationId:notification.id,all:false}));
    await create();await pool.query("UPDATE auth.users SET status='INACTIVE' WHERE id=$1",[user]);
    emit.mockClear();await processNotificationOutbox(emit);expect(emit).not.toHaveBeenCalled();
  });
  test.each([['get',''],['get','/unread-count'],['get','/preferences'],['patch','/preferences'],['put','/read-all'],['put','/11111111-1111-4111-8111-111111111111/read']])('%s %s requires authentication',async(method,path)=>{
    expect((await request(app)[method](`/api/v1/notifications${path}`)).status).toBe(401);
  });
  test('validation rejects malformed IDs, cursors, duplicate categories and untrusted fields',async()=>{
    expect((await api('put','/invalid/read')).status).toBe(400);
    expect((await api('get','?cursor=invalid')).status).toBe(400);
    expect((await api('get','?limit=51')).status).toBe(400);
    expect((await api('get','?unreadOnly=anything')).status).toBe(400);
    for(const preferences of [[{category:'FAKE',push:true}],[{category:'EXPLORE'}],[{category:'EXPLORE',push:true},{category:'EXPLORE',push:false}]])
      expect((await api('patch','/preferences').send({preferences})).status).toBe(400);
    expect((await api('put','/read-all').send({userId:other})).status).toBe(400);
    expect((await api('post').send(input())).status).toBe(404);
  });
  const enablePush=()=>{
    process.env.NOTIFICATION_PUSH_ENABLED='true';process.env.NOTIFICATION_FCM_PROJECT_ID='artictern-7a286';
    process.env.NOTIFICATION_FCM_CREDENTIALS_FILE='/not-used-by-mock-sender/firebase.json';
  };
  const register=async()=>{
    const deviceId=randomUUID();
    const response=await api('put','/push-devices').send({deviceId,platform:'android',token:`dummy-fcm-token-${randomUUID()}`});
    expect(response.status).toBe(200);expect(response.body.data).toEqual({deviceId,registered:true});return deviceId;
  };
  test('generic device endpoints share registry, enforce ownership and never return tokens',async()=>{
    const deviceId=await register();
    const response=await api('put','/push-devices').send({deviceId,platform:'ios',token:`rotated-dummy-token-${randomUUID()}`});
    expect(response.status).toBe(200);
    expect((await pool.query('SELECT platform FROM chat.push_devices WHERE id=$1',[deviceId])).rows[0].platform).toBe('ios');
    const previous=user;user=other;
    expect((await api('put','/push-devices').send({deviceId,platform:'android',token:`other-dummy-token-${randomUUID()}`})).status).toBe(409);
    await api('delete',`/push-devices/${deviceId}`);
    expect((await pool.query('SELECT * FROM chat.push_devices WHERE id=$1',[deviceId])).rows).toHaveLength(1);
    user=previous;expect((await api('delete',`/push-devices/${deviceId}`)).body.data).toEqual({deviceId,registered:false});
    expect((await api('put','/push-devices').send({deviceId,platform:'web',token:'short'})).status).toBe(400);
  });
  test('push enqueues per registered device once and FCM runs outside a DB transaction',async()=>{
    enablePush();await register();await register();
    const value=input();await create(value);await create(value);
    expect((await pool.query('SELECT * FROM notification.push_outbox')).rows).toHaveLength(2);
    const send=jest.fn().mockImplementation(async()=>{
      const {rows}=await pool.query("SELECT COUNT(*) FROM pg_stat_activity WHERE datname=current_database() AND state='idle in transaction'");
      expect(Number(rows[0].count)).toBe(0);
    });
    await processNotificationPush(send);expect(send).toHaveBeenCalledTimes(2);
    await processNotificationPush(send);expect(send).toHaveBeenCalledTimes(2);
    expect((await pool.query('SELECT completed_at,failure_code FROM notification.push_outbox')).rows.every(r=>r.completed_at&&r.failure_code===null)).toBe(true);
  });
  test.each(['read','preference','session','account','blocked','expired','device','logout'])('dispatch suppresses %s changes after enqueue',async reason=>{
    enablePush();const deviceId=await register();const {notification}=await create();
    if(reason==='read')await repository.read(user,notification.id);
    if(reason==='preference')await repository.updatePreferences(user,[{category:'EXPLORE',push:false}]);
    if(reason==='session')await pool.query("UPDATE auth.sessions SET expires_at=CURRENT_TIMESTAMP-INTERVAL '1 day'");
    if(reason==='account')await pool.query("UPDATE auth.users SET status='INACTIVE' WHERE id=$1",[user]);
    if(reason==='blocked')await pool.query('INSERT INTO users.blocked_users VALUES($1,$2)',[user,actor]);
    if(reason==='expired')await pool.query("UPDATE notification.push_outbox SET expires_at=clock_timestamp()-INTERVAL '1 second'");
    if(reason==='device')await pool.query('UPDATE chat.push_devices SET enabled=false');
    if(reason==='logout')await api('delete',`/push-devices/${deviceId}`);
    const send=jest.fn();await processNotificationPush(send);expect(send).not.toHaveBeenCalled();
  });
  test('disabled push and chat types never enqueue; transaction rollback removes queued pushes',async()=>{
    await register();await create();expect((await pool.query('SELECT * FROM notification.push_outbox')).rows).toEqual([]);
    enablePush();await create(input({type:'DIRECT_MESSAGE_RECEIVED'}));expect((await pool.query('SELECT * FROM notification.push_outbox')).rows).toEqual([]);
    await expect(db.transaction(async client=>{await repository.createInTransaction(client,input());throw Error('rollback');})).rejects.toThrow('rollback');
    expect((await pool.query('SELECT * FROM notification.push_outbox')).rows).toEqual([]);
  });
  test('transient FCM errors retry with Retry-After and terminal token errors disable only the matching token',async()=>{
    enablePush();const deviceId=await register();await create();
    await processNotificationPush(jest.fn().mockRejectedValue({response:{status:429,headers:{'retry-after':'600'}}}));
    let row=(await pool.query('SELECT * FROM notification.push_outbox')).rows[0];
    expect(row.attempts).toBe(1);expect(row.completed_at).toBeNull();
    expect(new Date(row.next_attempt_at).getTime()-Date.now()).toBeGreaterThan(590000);
    await pool.query('UPDATE notification.push_outbox SET next_attempt_at=clock_timestamp()');
    await processNotificationPush(jest.fn().mockRejectedValue({response:{status:404,data:{error:{details:[{'@type':'type.googleapis.com/google.firebase.fcm.v1.FcmError',errorCode:'UNREGISTERED'}]}}}}));
    row=(await pool.query('SELECT * FROM notification.push_outbox')).rows[0];expect(row.completed_at).not.toBeNull();expect(row.failure_code).toBe('UNREGISTERED');
    expect((await pool.query('SELECT enabled FROM chat.push_devices WHERE id=$1',[deviceId])).rows[0].enabled).toBe(false);
  });
  test('a rotating token is not disabled by an old-token FCM error',async()=>{
    enablePush();const deviceId=await register();await create();
    await processNotificationPush(async()=>{
      await api('put','/push-devices').send({deviceId,platform:'android',token:`new-dummy-token-${randomUUID()}`});
      throw {response:{status:404,data:{error:{details:[{'@type':'type.googleapis.com/google.firebase.fcm.v1.FcmError',errorCode:'UNREGISTERED'}]}}}};
    });
    expect((await pool.query('SELECT enabled FROM chat.push_devices WHERE id=$1',[deviceId])).rows[0].enabled).toBe(true);
  });
  test('five failed attempts complete a push and a crashed final attempt cannot trigger a sixth send',async()=>{
    enablePush();await register();await create();await pool.query('UPDATE notification.push_outbox SET attempts=4');
    const send=jest.fn().mockRejectedValue(Error('transient'));await processNotificationPush(send);
    expect(send).toHaveBeenCalledTimes(1);
    expect((await pool.query('SELECT attempts,completed_at FROM notification.push_outbox')).rows[0]).toMatchObject({attempts:5,completed_at:expect.any(Date)});
    await pool.query('UPDATE notification.push_outbox SET completed_at=NULL');
    send.mockClear();await processNotificationPush(send);expect(send).not.toHaveBeenCalled();
  });
  test('configuration failures do not consume attempts; expired leases are recoverable',async()=>{
    enablePush();await register();await create();delete process.env.NOTIFICATION_FCM_PROJECT_ID;
    const send=jest.fn();await processNotificationPush(send);expect(send).not.toHaveBeenCalled();
    expect((await pool.query('SELECT attempts FROM notification.push_outbox')).rows[0].attempts).toBe(0);
    enablePush();await pool.query("UPDATE notification.push_outbox SET lease_token=gen_random_uuid(),lease_until=clock_timestamp()+INTERVAL '1 minute'");
    await processNotificationPush(send);expect(send).not.toHaveBeenCalled();
    await pool.query("UPDATE notification.push_outbox SET lease_until=clock_timestamp()-INTERVAL '1 second'");
    await processNotificationPush(send);expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({actor_id:actor,actor:expect.objectContaining({userId:actor}),navigation:expect.objectContaining({screen:'POST',deepLink:expect.stringContaining('https://artictern.com/post/')})}));
  });
  test.each([['put','/push-devices'],['delete','/push-devices/11111111-1111-4111-8111-111111111111']])('%s %s requires authentication',async(method,path)=>{
    expect((await request(app)[method](`/api/v1/notifications${path}`)).status).toBe(401);
  });
  test('keyless relay configuration dispatches through the generic worker without credential files',async()=>{
    process.env.NOTIFICATION_PUSH_ENABLED='true';process.env.NOTIFICATION_RELAY_URL='https://relay.example/send';process.env.NOTIFICATION_RELAY_SECRET='a'.repeat(64);
    delete process.env.NOTIFICATION_FCM_PROJECT_ID;delete process.env.NOTIFICATION_FCM_CREDENTIALS_FILE;
    await register();await create();const send=jest.fn().mockResolvedValue();
    await processNotificationPush(send);expect(send).toHaveBeenCalledTimes(1);
    const row=(await pool.query('SELECT attempts,completed_at,failure_code FROM notification.push_outbox')).rows[0];
    expect(row).toMatchObject({attempts:1,completed_at:expect.any(Date),failure_code:null});
  });
  test('disabling generic push after enqueue leaves jobs untouched and sends nothing',async()=>{
    enablePush();await register();await create();delete process.env.NOTIFICATION_PUSH_ENABLED;
    const before=(await pool.query('SELECT * FROM notification.push_outbox')).rows;
    const send=jest.fn();await processNotificationPush(send);expect(send).not.toHaveBeenCalled();
    expect((await pool.query('SELECT * FROM notification.push_outbox')).rows).toEqual(before);
  });
  test('Been There notifies once with actor/action/post link, including remove/readd and concurrency',async()=>{
    enablePush();await register();const post=await newPost();
    await pool.query('UPDATE users.profiles SET display_name=$2 WHERE user_id=$1',[actor,'Sparsh']);
    await Promise.all([postBeenThere.add({postId:post,userId:actor}),postBeenThere.add({postId:post,userId:actor})]);
    await postBeenThere.remove({postId:post,userId:actor});await postBeenThere.add({postId:post,userId:actor});
    const list=(await repository.list(user,{limit:20})).notifications;expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({type:'POST_BEEN_THERE_RECEIVED',body:'Sparsh marked Been There on your post.',deepLink:`https://artictern.com/post/${post}`});
    const send=jest.fn();await processNotificationPush(send);expect(send).toHaveBeenCalledTimes(1);
    expect((await pool.query('SELECT * FROM notification.push_outbox')).rowCount).toBe(1);
  });
  test('repost notifies original owner; a like on repost notifies only reposter and links to repost',async()=>{
    const post=await newPost();
    const repost=await postReposts.set({originalPostId:post,userId:actor,message:'Caption'});
    await postReposts.set({originalPostId:post,userId:actor,message:'Updated caption'});
    expect((await repository.list(user,{limit:20})).notifications).toEqual([expect.objectContaining({type:'POST_REPOST_RECEIVED',deepLink:`https://artictern.com/post/${post}`})]);
    await react(repost.postId,other);
    expect((await repository.list(actor,{limit:20})).notifications).toEqual([expect.objectContaining({type:'POST_REACTION_RECEIVED',actorId:other,target:{type:'POST',id:repost.postId},deepLink:`https://artictern.com/post/${repost.postId}`})]);
    expect((await repository.list(user,{limit:20})).notifications).toHaveLength(1);
    expect((await pool.query('SELECT share_count FROM explore.posts WHERE id=$1',[post])).rows[0].share_count).toBe(1);
  });
  test('comment like notifies comment author, not post owner, and repeated/recreated like does not spam',async()=>{
    const post=await newPost(),c=await postComments.create({postId:post,userId:other,comment:'Comment',parentCommentId:null});
    await commentLikes.add({commentId:c.id,userId:actor});await commentLikes.add({commentId:c.id,userId:actor});
    await commentLikes.remove({commentId:c.id,userId:actor});await commentLikes.add({commentId:c.id,userId:actor});
    const list=(await repository.list(other,{limit:20})).notifications;expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({type:'COMMENT_LIKE_RECEIVED',body:expect.stringContaining('liked your comment.'),navigation:{params:{postId:post,commentId:c.id},deepLink:`https://artictern.com/post/${post}`}});
    expect((await repository.list(user,{limit:20})).notifications.every(n=>n.type!=='COMMENT_LIKE_RECEIVED')).toBe(true);
  });
  test('tag insertion atomically notifies tagged users with distinct action text',async()=>{
    const post=await newPost(actor);
    await db.transaction(client=>postCreate.insertTaggedUsers({client,postId:post,userId:actor,taggedUserIds:[user,other]}));
    for(const recipient of [user,other])expect((await repository.list(recipient,{limit:20})).notifications)
      .toEqual([expect.objectContaining({type:'POST_TAG_RECEIVED',body:expect.stringContaining('tagged you in a post.'),deepLink:`https://artictern.com/post/${post}`})]);
  });
  test('new action notifications suppress self and both-direction blocks without changing action success',async()=>{
    await postBeenThere.add({postId:await newPost(actor),userId:actor});
    expect((await pool.query('SELECT * FROM notification.notifications')).rowCount).toBe(0);
    for(const [a,b]of [[user,actor],[actor,user]]){
      await pool.query('TRUNCATE users.blocked_users');await pool.query('INSERT INTO users.blocked_users VALUES($1,$2)',[a,b]);
      const post=await newPost();await postBeenThere.add({postId:post,userId:actor});await postReposts.set({originalPostId:post,userId:actor,message:null});
    }
    expect((await pool.query('SELECT * FROM notification.notifications')).rowCount).toBe(0);
  });
  test('producer failure rolls back Been There mutation and tagged rows',async()=>{
    const post=await newPost(),tagPost=await newPost(actor);failJournal=true;
    await expect(postBeenThere.add({postId:post,userId:actor})).rejects.toThrow();
    await expect(db.transaction(client=>postCreate.insertTaggedUsers({client,postId:tagPost,userId:actor,taggedUserIds:[user]}))).rejects.toThrow();
    expect((await pool.query('SELECT * FROM explore.post_been_there')).rowCount).toBe(0);
    expect((await pool.query('SELECT * FROM explore.post_tagged_users')).rowCount).toBe(0);
  });
  test('legacy reaction event keys are recognized when a like is removed and recreated',async()=>{
    const post=await newPost();await react(post);
    await pool.query("UPDATE notification.notifications SET event_key='post-reaction:legacy:received'");
    await postReactions.deleteReaction({postId:post,userId:actor});await react(post);
    expect((await pool.query('SELECT * FROM notification.notifications')).rowCount).toBe(1);
  });
  const expenseSetup=async()=>{
    const tripId=randomUUID(),itineraryId=randomUUID();
    await pool.query('INSERT INTO itinerary.itineraries(id) VALUES($1)',[itineraryId]);
    await pool.query('INSERT INTO trip.trips VALUES($1,$2)',[tripId,itineraryId]);
    for(const id of [user,actor,other])await pool.query("INSERT INTO trip.trip_participants VALUES($1,$2,'ACTIVE')",[tripId,id]);
    const input={paidBy:actor,category:'FOOD',title:'Private expense',amount:100,currencyCode:'INR',paymentMethod:'CASH',expenseDate:'2026-12-24',splitType:'EQUAL'};
    const splits=[{userId:actor,amount:50,percentage:null},{userId:user,amount:50,percentage:null}];
    return {tripId,itineraryId,input,splits};
  };
  test('expense add/edit/delete notifies affected users only; no-op patch and delete retries are silent',async()=>{
    enablePush();await register();const f=await expenseSetup();
    const first=await expenses.create({tripId:f.tripId,createdBy:actor,input:f.input,splits:f.splits});
    await expenses.update({expenseId:first.expense.id,input:{title:'Changed private title'},actorId:actor});
    await expenses.update({expenseId:first.expense.id,input:{title:'Changed private title'},actorId:actor});
    await expenses.softDelete({expenseId:first.expense.id,actorId:actor});await expenses.softDelete({expenseId:first.expense.id,actorId:actor});
    const list=(await repository.list(user,{limit:20})).notifications;
    expect(list.map(n=>n.type).sort()).toEqual(['SHARED_EXPENSE_ADDED','EXPENSE_SHARE_EDITED','SHARED_EXPENSE_DELETED'].sort());
    expect(list.every(n=>n.deepLink===`https://artictern.com/itinerary/${f.itineraryId}/expenses`)).toBe(true);
    for(const notification of list)expect(notification.navigation).toMatchObject({screen:'EXPENSE_DASHBOARD',params:{itineraryId:f.itineraryId}});
    expect(JSON.stringify(list)).not.toMatch(/Private expense|Changed private title|100\.00/);
    expect((await repository.list(other,{limit:20})).notifications).toHaveLength(0);
    const send=jest.fn();await processNotificationPush(send);expect(send).toHaveBeenCalledTimes(3);
  });
  test('split edits notify both removed and added affected members without changing accounting',async()=>{
    const f=await expenseSetup(),created=await expenses.create({tripId:f.tripId,createdBy:actor,input:f.input,splits:f.splits});
    await expenses.replaceSplits({expenseId:created.expense.id,amount:100,splitType:'EQUAL',actorId:actor,
      splits:[{userId:actor,amount:50,percentage:null},{userId:other,amount:50,percentage:null}]});
    for(const id of [user,other])expect((await repository.list(id,{limit:20})).notifications.some(n=>n.type==='EXPENSE_SHARE_EDITED')).toBe(true);
    expect((await expenses.getBalances({tripId:f.tripId})).find(r=>r.user_id===other).net_amount).toBe('-50.00');
  });
  test('settlement creation and confirmation notify only the counterparty with unchanged balance calculations',async()=>{
    enablePush();await register();
    const f=await expenseSetup();await expenses.create({tripId:f.tripId,createdBy:actor,input:f.input,splits:f.splits});
    const settlement=await settlements.create({tripId:f.tripId,userId:user,input:{toUserId:actor,amount:25,currencyCode:'INR'}});
    expect((await repository.list(actor,{limit:20})).notifications.map(n=>n.type)).toContain('EXPENSE_SETTLEMENT_CREATED');
    await settlements.resolve({tripId:f.tripId,settlementId:settlement.id,userId:actor,status:'CONFIRMED'});
    expect((await repository.list(user,{limit:20})).notifications.map(n=>n.type)).toContain('EXPENSE_SETTLEMENT_CONFIRMED');
    const navigation={screen:'EXPENSE_DASHBOARD',deepLink:`https://artictern.com/itinerary/${f.itineraryId}/expenses?settlementId=${settlement.id}`,params:{itineraryId:f.itineraryId,settlementId:settlement.id}};
    for(const [recipient,type] of [[actor,'EXPENSE_SETTLEMENT_CREATED'],[user,'EXPENSE_SETTLEMENT_CONFIRMED']]){
      expect((await repository.list(recipient,{limit:20})).notifications.find(n=>n.type===type)).toMatchObject({navigation,deepLink:navigation.deepLink});
    }
    const response=await api('get');expect(response.status).toBe(200);
    const confirmed=response.body.data.notifications.find(n=>n.type==='EXPENSE_SETTLEMENT_CONFIRMED');
    expect(confirmed).toMatchObject({navigation,deepLink:navigation.deepLink});
    const emit=jest.fn();await processNotificationOutbox(emit);
    expect(emit).toHaveBeenCalledWith(user,'notification.created',expect.objectContaining({notification:expect.objectContaining({type:'EXPENSE_SETTLEMENT_CONFIRMED',navigation})}));
    const send=jest.fn();await processNotificationPush(send);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({type:'EXPENSE_SETTLEMENT_CONFIRMED',navigation}));
    expect((await repository.read(user,confirmed.id)).notification).toMatchObject({navigation});
    expect((await expenses.getBalances({tripId:f.tripId})).find(r=>r.user_id===user).net_amount).toBe('-25.00');
    expect(await settlements.resolve({tripId:f.tripId,settlementId:settlement.id,userId:actor,status:'CONFIRMED'})).toBeNull();
  });
  test.each(['REJECTED','CANCELLED'])('settlement %s produces one counterpart alert',async status=>{
    const f=await expenseSetup();await expenses.create({tripId:f.tripId,createdBy:actor,input:f.input,splits:f.splits});
    const settlement=await settlements.create({tripId:f.tripId,userId:user,input:{toUserId:actor,amount:25,currencyCode:'INR'}});
    await settlements.resolve({tripId:f.tripId,settlementId:settlement.id,userId:status==='CANCELLED'?user:actor,status});
    const recipient=status==='CANCELLED'?actor:user;
    expect((await repository.list(recipient,{limit:20})).notifications.filter(n=>n.type===`EXPENSE_SETTLEMENT_${status}`)).toHaveLength(1);
    expect((await repository.list(recipient,{limit:20})).notifications.find(n=>n.type===`EXPENSE_SETTLEMENT_${status}`).navigation)
      .toEqual({screen:'EXPENSE_DASHBOARD',deepLink:`https://artictern.com/itinerary/${f.itineraryId}/expenses?settlementId=${settlement.id}`,params:{itineraryId:f.itineraryId,settlementId:settlement.id}});
  });
  test('manual reminder uses durable preference-aware notifications; removed members get no delayed expense push',async()=>{
    enablePush();await register();const f=await expenseSetup();
    await db.transaction(client=>notifyExpenseEvent(client,{tripId:f.tripId,actorId:actor,userIds:[user],type:'MANUAL_SETTLE_UP_REMINDER',identity:'reminder1'}));
    expect((await repository.list(user,{limit:20})).notifications[0].type).toBe('MANUAL_SETTLE_UP_REMINDER');
    await pool.query("UPDATE trip.trip_participants SET status='LEFT' WHERE trip_id=$1 AND user_id=$2",[f.tripId,user]);
    const send=jest.fn();await processNotificationPush(send);expect(send).not.toHaveBeenCalled();
  });
  test('financial notification journal failure rolls back expense and splits',async()=>{
    const f=await expenseSetup();failJournal=true;
    await expect(expenses.create({tripId:f.tripId,createdBy:actor,input:f.input,splits:f.splits})).rejects.toThrow();
    expect((await pool.query('SELECT * FROM trip.trip_expenses')).rowCount).toBe(0);
    expect((await pool.query('SELECT * FROM trip.trip_expense_splits')).rowCount).toBe(0);
  });
  test('post-repost reaction produces push to the reposter device, not a second original-owner alert',async()=>{
    enablePush();const post=await newPost();const repost=await postReposts.set({originalPostId:post,userId:actor,message:null});
    const actorSession=randomUUID();
    await pool.query("INSERT INTO auth.sessions VALUES($1,$2,CURRENT_TIMESTAMP+interval '1 day')",[actorSession,actor]);
    await pool.query("INSERT INTO chat.push_devices(id,user_id,session_id,platform,token,token_hash) VALUES($1,$2,$3,'android','reposter-token','reposter-hash')",[randomUUID(),actor,actorSession]);
    await react(repost.postId,other);const send=jest.fn();await processNotificationPush(send);
    expect(send).toHaveBeenCalledTimes(1);expect(send.mock.calls[0][0]).toMatchObject({user_id:actor,type:'POST_REACTION_RECEIVED',target:{type:'POST',id:repost.postId}});
  });
  const newAction=async type=>{
    const post=await newPost();
    if(type==='been')return postBeenThere.add({postId:post,userId:actor});
    if(type==='repost')return postReposts.set({originalPostId:post,userId:actor,message:null});
    if(type==='tag')return db.transaction(client=>postCreate.insertTaggedUsers({client,postId:post,userId:actor,taggedUserIds:[user]}));
    const {rows:[c]}=await pool.query('INSERT INTO explore.comments(post_id,user_id,comment) VALUES($1,$2,$3) RETURNING *',[post,user,'Comment']);
    return commentLikes.add({commentId:c.id,userId:actor});
  };
  test.each(['been','repost','tag','comment'])('%s respects disabled EXPLORE inbox and push preferences',async type=>{
    enablePush();await register();await pool.query("INSERT INTO notification.preferences(user_id,category,in_app,push) VALUES($1,'EXPLORE',false,false)",[user]);
    await newAction(type);expect((await repository.list(user,{limit:20})).notifications).toHaveLength(0);
    expect((await pool.query('SELECT * FROM notification.push_outbox')).rowCount).toBe(0);
  });
  test.each(['been','repost','tag','comment'])('%s skips inactive or deleted-profile recipients',async type=>{
    await pool.query("UPDATE auth.users SET status='SUSPENDED' WHERE id=$1",[user]);await newAction(type);
    await pool.query("UPDATE auth.users SET status='ACTIVE' WHERE id=$1",[user]);
    await pool.query('UPDATE users.profiles SET deleted_at=now() WHERE user_id=$1',[user]);await newAction(type);
    expect((await pool.query('SELECT * FROM notification.notifications')).rowCount).toBe(0);
  });
  test.each(['been','repost','tag','comment'])('%s cancelled source suppresses queued push',async type=>{
    enablePush();await register();await newAction(type);
    const table={been:'explore.post_been_there',repost:'explore.post_reshare',tag:'explore.post_tagged_users',comment:'explore.comment_likes'}[type];
    await pool.query(`DELETE FROM ${table}`);const send=jest.fn();await processNotificationPush(send);
    expect(send).not.toHaveBeenCalled();
    expect((await pool.query('SELECT failure_code FROM notification.push_outbox')).rows).toEqual([{failure_code:'SUPPRESSED'}]);
  });
  test('post reaction legacy history read state is not reset by unlike/re-like',async()=>{
    const post=await newPost();await react(post);const original=(await repository.list(user,{limit:20})).notifications[0];
    await repository.read(user,original.id);await postReactions.deleteReaction({postId:post,userId:actor});await react(post);
    const list=(await repository.list(user,{limit:20})).notifications;expect(list).toHaveLength(1);
    expect(list[0].id).toBe(original.id);expect(list[0].readAt).not.toBeNull();
  });
  test('comment delete/recreate and concurrent comments share one bounded window, then a later comment alerts',async()=>{
    const post=await newPost(),first=await comment(post);
    await pool.query('DELETE FROM explore.comments WHERE id=$1',[first.id]);
    await Promise.all([comment(post),comment(post)]);
    expect((await pool.query("SELECT * FROM notification.notifications WHERE type='POST_COMMENT_RECEIVED'")).rows).toHaveLength(1);
    await pool.query("UPDATE notification.comment_alert_windows SET expires_at=clock_timestamp()-INTERVAL '1 second'");
    await comment(post);
    expect((await pool.query("SELECT * FROM notification.notifications WHERE type='POST_COMMENT_RECEIVED'")).rows).toHaveLength(2);
  });
  test('comment window rolls back with a failed notification and does not suppress retry',async()=>{
    const post=await newPost();failJournal=true;await expect(comment(post)).rejects.toThrow();
    expect((await pool.query('SELECT * FROM notification.comment_alert_windows')).rows).toHaveLength(0);
    failJournal=false;await comment(post);expect((await repository.list(user,{limit:20})).notifications).toHaveLength(1);
  });
  test('turning off in-app preferences also suppresses an already queued realtime alert',async()=>{
    await create();await repository.updatePreferences(user,[{category:'EXPLORE',inApp:false}]);
    const emit=jest.fn();await processNotificationOutbox(emit);expect(emit).not.toHaveBeenCalled();
    expect((await pool.query('SELECT completed_at FROM notification.event_outbox')).rows[0].completed_at).not.toBeNull();
  });
});
