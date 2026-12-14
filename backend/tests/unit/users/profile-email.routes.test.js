import {jest} from '@jest/globals';
import express from 'express';
import request from 'supertest';
import Mapper from '../../../src/modules/users/mappers/profile.mapper.js';
import {updateMyProfileSchema} from '../../../src/modules/users/validations/profile.validation.js';
const service={send:jest.fn(),verify:jest.fn()};
const userId='11111111-1111-4111-8111-111111111111',challengeId='22222222-2222-4222-8222-222222222222';
jest.unstable_mockModule('../../../src/modules/users/email/profile-email.service.js',()=>({default:service}));
jest.unstable_mockModule('../../../src/middleware/auth.middleware.js',()=>({default:{authenticate:(req,res,next)=>{
  if(!req.headers.authorization)return res.status(401).json({success:false});req.user={id:userId};next();
}}}));
const {default:router}=await import('../../../src/modules/users/email/profile-email.routes.js');
const {default:errors}=await import('../../../src/middleware/error.middleware.js');
const app=express();app.use(express.json());app.use('/api/v1/users',router);app.use(errors);
beforeEach(()=>{jest.clearAllMocks();service.send.mockResolvedValue({challengeId});service.verify.mockResolvedValue({email:'a@example.test',emailVerified:true});});
test.each(['send-otp','verify-otp'])('%s requires authentication',async path=>{
  expect((await request(app).post(`/api/v1/users/me/email/${path}`).send({})).status).toBe(401);
  expect(service.send).not.toHaveBeenCalled();expect(service.verify).not.toHaveBeenCalled();
});
test('send normalizes email and binds the request to the authenticated user',async()=>{
  const res=await request(app).post('/api/v1/users/me/email/send-otp').set('Authorization','Bearer test').send({email:' A@Example.Test '});
  expect(res.status).toBe(200);expect(res.body).toMatchObject({success:true,message:'Verification code sent successfully.',data:{challengeId}});
  expect(service.send).toHaveBeenCalledWith(userId,'a@example.test');
});
test('verify forwards challenge and code without creating a login session',async()=>{
  const res=await request(app).post('/api/v1/users/me/email/verify-otp').set('Authorization','Bearer test').send({email:'A@Example.Test',challengeId,otp:'123456'});
  expect(res.status).toBe(200);expect(res.body.data).toEqual({email:'a@example.test',emailVerified:true});
  expect(service.verify).toHaveBeenCalledWith(userId,{email:'a@example.test',challengeId,otp:'123456'});
  expect(res.headers['set-cookie']).toBeUndefined();
});
test.each([
  ['send-otp',{email:'invalid'}],['send-otp',{email:'a@example.test',userId}],
  ['verify-otp',{email:'a@example.test',challengeId,otp:'12345'}],
  ['verify-otp',{email:'a@example.test',challengeId:'bad',otp:'123456'}],
  ['verify-otp',{email:'a@example.test',otp:'123456'}],
  ['verify-otp',{email:'a@example.test',challengeId,otp:'123456',provider:'email'}],
])('%s rejects invalid or extra fields %j',async(path,body)=>{
  expect((await request(app).post(`/api/v1/users/me/email/${path}`).set('Authorization','Bearer test').send(body)).status).toBe(400);
  expect(service.send).not.toHaveBeenCalled();expect(service.verify).not.toHaveBeenCalled();
});
test('private profile exposes email; public profile never includes it',()=>{
  const profile={email:'private@example.test',email_verified_at:'2026-12-14T00:00:00Z'};
  expect(Mapper.toResponse(profile)).toMatchObject({email:profile.email,emailVerified:true,emailVerifiedAt:profile.email_verified_at});
  expect(Mapper.toResponse({})).toMatchObject({email:null,emailVerified:false,emailVerifiedAt:null});
  for(const key of ['email','emailVerified','emailVerifiedAt'])expect(Mapper.toPublicResponse(profile)).not.toHaveProperty(key);
  for(const key of ['email','emailVerified','emailVerifiedAt'])expect(Mapper.toPrivatePreview(profile)).not.toHaveProperty(key);
});
test.each(['email','emailVerified','emailVerifiedAt'])('profile PATCH cannot bypass verification via %s',key=>{
  expect(updateMyProfileSchema.safeParse({params:{},query:{},body:{displayName:'Name',[key]:key==='email'?'x@example.test':true}}).success).toBe(false);
});
