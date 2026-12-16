import {jest} from '@jest/globals';
import express from 'express';
import request from 'supertest';
const getPostsByIds=jest.fn();
jest.unstable_mockModule('../../../src/modules/media/video-processing.queue.js',()=>({
  enqueueVideoAssets:jest.fn(),enqueueVideoStorageSync:jest.fn(),
}));
jest.unstable_mockModule('../../../src/modules/users/repositories/posts.repository.js',()=>({default:{getPostsByIds}}));
jest.unstable_mockModule('../../../src/middleware/auth.middleware.js',()=>({default:{authenticate:(req,res,next)=>{
  if(req.headers.authorization!=='Bearer test')return res.status(401).json({success:false});
  req.user={id:viewer};next();
}}}));
const {default:router}=await import('../../../src/modules/posts/posts.routes.js');
const {default:errors}=await import('../../../src/middleware/error.middleware.js');
const {default:service}=await import('../../../src/modules/posts/services/post-details.service.js');
const id='11111111-1111-4111-8111-111111111111',viewer='22222222-2222-4222-8222-222222222222';
const app=express();app.use(express.json());app.use('/api/v1/posts',router);app.use(errors);
const get=(suffix=id)=>request(app).get(`/api/v1/posts/${suffix}`).set('Authorization','Bearer test');
beforeEach(()=>{jest.clearAllMocks();getPostsByIds.mockResolvedValue([]);});
test('requires authentication before fetching post details',async()=>{
  expect((await request(app).get(`/api/v1/posts/${id}`)).status).toBe(401);
  expect(getPostsByIds).not.toHaveBeenCalled();
});
test('returns the existing feed object without remapping or losing viewer fields',async()=>{
  const post={id,caption:'Caption',author:{userId:viewer},assets:[{url:'/image'}],engagement:{likeCount:2},viewer:{saved:true},repost:{originalPost:null}};
  getPostsByIds.mockResolvedValue([post]);
  const response=await get();
  expect(response.status).toBe(200);
  expect(response.body).toMatchObject({success:true,message:'Post fetched successfully.',data:{post}});
  expect(getPostsByIds).toHaveBeenCalledWith({postIds:[id],viewerUserId:viewer});
  expect((await service.get({postId:id,userId:viewer})).post).toBe(post);
});
test('a post omitted by existing feed filtering returns the standard 404',async()=>{
  const response=await get();
  expect(response.status).toBe(404);
  expect(response.body.message).toBe('Post not found.');
  expect(response.body).not.toHaveProperty('data');
});
test.each(['invalid',`${id}?limit=1`,`${id}?viewerUserId=other`])('rejects invalid parameters %s',async path=>{
  expect((await get(path)).status).toBe(400);expect(getPostsByIds).not.toHaveBeenCalled();
});
test('rejects extra body fields',async()=>{
  expect((await get().send({userId:viewer})).status).toBe(400);
  expect(getPostsByIds).not.toHaveBeenCalled();
});
test('unexpected repository errors are forwarded and sanitized',async()=>{
  getPostsByIds.mockRejectedValue(Error('private DB detail'));
  const response=await get();
  expect(response.status).toBe(500);expect(JSON.stringify(response.body)).not.toContain('private DB detail');
});
