import {jest} from '@jest/globals';
import express from 'express';
import request from 'supertest';
import pg from 'pg';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {userInfo} from 'node:os';
import {randomUUID} from 'node:crypto';

let directory,pool,owner,author,viewer,liker,post,comment,reply;
jest.unstable_mockModule('../../../src/database/database-manager.js',()=>({default:{query:(...args)=>pool.query(...args)}}));
jest.unstable_mockModule('../../../src/middleware/auth.middleware.js',()=>({default:{authenticate:(req,res,next)=>{
  const token=req.get('Authorization')?.replace('Bearer ','');
  if(![owner,author,viewer,liker].includes(token)||!token){return res.sendStatus(401);}
  req.user={id:token};next();
}}}));
const {default:routes}=await import('../../../src/modules/posts/comments.routes.js');
const {default:likes}=await import('../../../src/modules/posts/repositories/comment-likes.repository.js');
const app=express();app.use(express.json());app.use('/api/v1/comments',routes);
app.use((error,_req,res,next)=>{void next;res.status(error.statusCode??500).json({code:error.code,message:error.message});});
const get=(path,who=author)=>{const req=request(app).get('/api/v1/comments/'+path);return who?req.set('Authorization','Bearer '+who):req;};
const connect=(a,b)=>pool.query('INSERT INTO users.connections(id,user_low_id,user_high_id) VALUES($1,$2,$3)',[randomUUID(),...[a,b].sort()]);

(process.env.RUN_COMMENT_READ_DB_TESTS==='1'?describe:describe.skip)('comment read and liked-list access on isolated PostgreSQL',()=>{
  beforeAll(async()=>{
    directory=mkdtempSync('/tmp/artictern-comment-read-');
    execFileSync('initdb',['-D',`${directory}/data`,'--auth=trust','--no-locale','--encoding=UTF8'],{stdio:'pipe'});
    execFileSync('pg_ctl',['-D',`${directory}/data`,'-l',`${directory}/pg.log`,'-o',`-k ${directory} -h ''`,'-w','start'],{stdio:'pipe'});
    pool=new pg.Pool({host:directory,user:userInfo().username,database:'postgres'});
    await pool.query(`CREATE SCHEMA auth;CREATE SCHEMA users;CREATE SCHEMA media;CREATE SCHEMA explore;
      CREATE TABLE auth.users(id uuid PRIMARY KEY,status text DEFAULT 'ACTIVE');
      CREATE TABLE media.assets(id uuid PRIMARY KEY,storage_provider text,bucket text,storage_key text,mime_type text,deleted_at timestamp);
      CREATE TABLE users.profiles(user_id uuid PRIMARY KEY REFERENCES auth.users ON DELETE CASCADE,username text,display_name text,
        is_verified boolean DEFAULT false,is_private boolean DEFAULT false,profile_photo_asset_id uuid,deleted_at timestamp);
      CREATE TABLE users.blocked_users(user_id uuid REFERENCES auth.users ON DELETE CASCADE,blocked_user_id uuid REFERENCES auth.users ON DELETE CASCADE);
      CREATE TABLE users.connections(id uuid PRIMARY KEY,user_low_id uuid REFERENCES auth.users ON DELETE CASCADE,
        user_high_id uuid REFERENCES auth.users ON DELETE CASCADE,UNIQUE(user_low_id,user_high_id));
      CREATE TABLE users.connection_requests(id uuid PRIMARY KEY,sender_user_id uuid REFERENCES auth.users ON DELETE CASCADE,
        receiver_user_id uuid REFERENCES auth.users ON DELETE CASCADE,status text,created_at timestamp DEFAULT now());
      CREATE TABLE explore.posts(id uuid PRIMARY KEY,user_id uuid REFERENCES auth.users ON DELETE CASCADE,visibility text DEFAULT 'PUBLIC',deleted_at timestamp);
      CREATE TABLE explore.comments(id uuid PRIMARY KEY,post_id uuid REFERENCES explore.posts ON DELETE CASCADE,user_id uuid REFERENCES auth.users ON DELETE CASCADE,
        comment text,parent_comment_id uuid REFERENCES explore.comments ON DELETE CASCADE,like_count bigint DEFAULT 0,
        created_at timestamp DEFAULT clock_timestamp(),updated_at timestamp DEFAULT clock_timestamp());
      CREATE TABLE explore.comment_likes(id uuid PRIMARY KEY,comment_id uuid REFERENCES explore.comments ON DELETE CASCADE,
        user_id uuid REFERENCES auth.users ON DELETE CASCADE,created_at timestamp DEFAULT clock_timestamp(),UNIQUE(comment_id,user_id));`);
  },30000);
  afterAll(async()=>{
    await pool?.end();if(directory){try{execFileSync('pg_ctl',['-D',`${directory}/data`,'-m','fast','-w','stop'],{stdio:'pipe'});}
      finally{rmSync(directory,{recursive:true,force:true});}}
  });
  beforeEach(async()=>{
    await pool.query('TRUNCATE auth.users CASCADE');
    [owner,author,viewer,liker,post,comment,reply]=Array.from({length:7},randomUUID);
    for(const [id,name]of [[owner,'post_owner'],[author,'comment_author'],[viewer,'viewer'],[liker,'liker']]){
      await pool.query('INSERT INTO auth.users(id) VALUES($1)',[id]);
      await pool.query('INSERT INTO users.profiles(user_id,username,display_name) VALUES($1,$2,$2)',[id,name]);
    }
    await pool.query('INSERT INTO explore.posts(id,user_id) VALUES($1,$2)',[post,owner]);
    await pool.query("INSERT INTO explore.comments(id,post_id,user_id,comment) VALUES($1,$2,$3,'Target comment')",[comment,post,author]);
    await pool.query("INSERT INTO explore.comments(id,post_id,user_id,comment,parent_comment_id) VALUES($1,$2,$3,'Target reply',$4)",[reply,post,viewer,comment]);
    for(const id of [viewer,liker])await pool.query('INSERT INTO explore.comment_likes(id,comment_id,user_id) VALUES($1,$2,$3)',[randomUUID(),comment,id]);
    await pool.query('UPDATE explore.comments SET like_count=2 WHERE id=$1',[comment]);
  });
  test.each(['owner','author'])('%s can list likers with unchanged response shape',async role=>{
    const response=await get(comment+'/likes',role==='owner'?owner:author);
    expect(response.status).toBe(200);expect(response.body.data).toMatchObject({commentId:comment,likeCount:2,pagination:{hasMore:false,nextCursor:null}});
    expect(response.body.data.users).toHaveLength(2);
  });
  test('unrelated viewers cannot list likers even when the post and comment are visible',async()=>{
    expect((await get(comment,viewer)).status).toBe(200);
    expect((await get(comment+'/likes',viewer)).status).toBe(404);
    const result=await likes.listByComment({commentId:comment,viewerUserId:viewer});
    expect(result.rows).toHaveLength(0);
  });
  test('lookup returns correct ownership/like flags and reply context with private no-store caching',async()=>{
    const a=await get(comment);expect(a.status).toBe(200);expect(a.headers['cache-control']).toBe('private, no-store');
    expect(a.body.data.comment).toMatchObject({id:comment,postId:post,comment:'Target comment',parentCommentId:null,
      likeCount:2,replyCount:1,viewerIsAuthor:true,viewerHasLiked:false,canViewLikes:true,author:{id:author}});
    expect((await get(comment,owner)).body.data.comment.canViewLikes).toBe(true);
    const outsider=(await get(comment,viewer)).body.data.comment;
    expect(outsider).toMatchObject({viewerHasLiked:true,viewerIsAuthor:false,canViewLikes:false});
    expect((await get(reply,viewer)).body.data.comment).toMatchObject({id:reply,parentCommentId:comment,postId:post,isReply:true,canViewLikes:true});
  });
  test('old comments and replies are located directly without loading feed/comment pages',async()=>{
    await pool.query("UPDATE explore.comments SET created_at='2020-01-01' WHERE id IN ($1,$2)",[comment,reply]);
    for(let i=0;i<30;i++)await pool.query("INSERT INTO explore.comments(id,post_id,user_id,comment) VALUES($1,$2,$3,'Newer')",[randomUUID(),post,owner]);
    expect((await get(comment)).body.data.comment.id).toBe(comment);
    expect((await get(reply)).body.data.comment.parentCommentId).toBe(comment);
  });
  test('private post requires accepted connection even for comment author; owner retains access',async()=>{
    await pool.query("UPDATE explore.posts SET visibility='PRIVATE' WHERE id=$1",[post]);
    expect((await get(comment)).status).toBe(404);expect((await get(comment+'/likes')).status).toBe(404);
    expect((await get(comment,owner)).status).toBe(200);expect((await get(comment+'/likes',owner)).status).toBe(200);
    await connect(owner,author);
    expect((await get(comment)).status).toBe(200);expect((await get(comment+'/likes')).status).toBe(200);
  });
  test.each(['forward','reverse'])('post-owner block %s denies comment-author reads and liked lists',async direction=>{
    await pool.query('INSERT INTO users.blocked_users VALUES($1,$2)',direction==='forward'?[owner,author]:[author,owner]);
    expect((await get(comment)).status).toBe(404);expect((await get(comment+'/likes')).status).toBe(404);
  });
  test.each(['forward','reverse'])('comment-author block %s hides target from viewer and post owner',async direction=>{
    for(const who of [viewer,owner]){
      await pool.query('INSERT INTO users.blocked_users VALUES($1,$2)',direction==='forward'?[who,author]:[author,who]);
      expect((await get(comment,who)).status).toBe(404);
      if(who===owner)expect((await get(comment+'/likes',who)).status).toBe(404);
      await pool.query('DELETE FROM users.blocked_users');
    }
  });
  test('liker block filtering and canonical count remain unchanged for comment author',async()=>{
    await pool.query('INSERT INTO users.blocked_users VALUES($1,$2)',[author,liker]);
    const response=await get(comment+'/likes');expect(response.status).toBe(200);
    expect(response.body.data.likeCount).toBe(2);expect(response.body.data.users).toHaveLength(1);
    expect(response.body.data.users[0].user.id).toBe(viewer);
  });
  test('deleted and nonexistent targets return indistinguishable 404 without leaking context',async()=>{
    const missing=await get(randomUUID());expect(missing.status).toBe(404);
    await pool.query('UPDATE explore.posts SET deleted_at=now() WHERE id=$1',[post]);
    expect((await get(comment)).body).toEqual(missing.body);expect((await get(comment+'/likes')).status).toBe(404);
    await pool.query('UPDATE explore.posts SET deleted_at=NULL WHERE id=$1',[post]);
    await pool.query('DELETE FROM explore.comments WHERE id=$1',[comment]);
    expect((await get(reply)).body).toEqual(missing.body);
  });
  test('liker pagination keeps microsecond order and does not duplicate rows',async()=>{
    await pool.query("UPDATE explore.comment_likes SET created_at='2026-12-31 10:00:00.123456'");
    const first=(await get(comment+'/likes?limit=1')).body.data;
    expect(first.pagination.hasMore).toBe(true);
    const next=(await get(comment+'/likes?limit=1&cursor='+encodeURIComponent(first.pagination.nextCursor))).body.data;
    expect(next.users).toHaveLength(1);expect(next.users[0].id).not.toBe(first.users[0].id);expect(next.pagination.hasMore).toBe(false);
  });
  test('final liker query rechecks visibility after an earlier authorized context',async()=>{
    expect(await likes.findOwnerListContext({commentId:comment,viewerUserId:author})).not.toBeNull();
    await pool.query("UPDATE explore.posts SET visibility='PRIVATE' WHERE id=$1",[post]);
    expect((await likes.listByComment({commentId:comment,viewerUserId:author})).rows).toHaveLength(0);
  });
  test('auth, malformed IDs and extra parameters fail before returning data',async()=>{
    for(const path of [comment,comment+'/likes'])expect((await get(path,null)).status).toBe(401);
    expect((await get('not-uuid')).status).toBe(400);
    expect((await get(comment+'?userId='+owner)).status).toBe(400);
    expect((await get(comment).send({userId:owner})).status).toBe(400);
    expect((await get(comment+'/likes?limit=0')).status).toBe(400);
    expect((await get(comment+'/likes?cursor=bad')).status).toBe(400);
  });
  test('lookups do not mutate comments, counts, likes or notifications',async()=>{
    const snapshot=async()=>JSON.stringify((await pool.query(`SELECT jsonb_build_object(
      'comments',(SELECT jsonb_agg(to_jsonb(c) ORDER BY id) FROM explore.comments c),
      'likes',(SELECT jsonb_agg(to_jsonb(l) ORDER BY id) FROM explore.comment_likes l)) AS state`)).rows);
    const before=await snapshot();await get(comment);await get(reply);await get(comment+'/likes');
    expect(await snapshot()).toBe(before);
  });
});
