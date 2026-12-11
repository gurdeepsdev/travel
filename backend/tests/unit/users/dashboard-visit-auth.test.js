import {jest} from '@jest/globals';
import jwt from 'jsonwebtoken';
import {generateKeyPairSync,randomUUID} from 'node:crypto';
const query=jest.fn();
jest.unstable_mockModule('../../../src/database/database-manager.js',()=>({default:{query}}));
const {authenticateDashboardReviewer:auth,requestDigest}=await import('../../../src/modules/users/visit-review/dashboard-auth.js');
const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const other=generateKeyPairSync('rsa',{modulusLength:2048});
const reviewer=randomUUID(),dashboard='7',issuer='dashboard-uat';
const original={...process.env};
const req=()=>({method:'GET',originalUrl:'/api/v1/integrations/dashboard/visit-verifications?limit=20&status=PENDING',body:{}});
function token(request,claims={},key=privateKey,options={}){const {sub,...rest}=claims;return jwt.sign({type:'visit-review-service',role:'admin',scope:'visit-review:read visit-review:write',requestHash:requestDigest(request),...rest},key,{algorithm:'RS256',issuer,audience:'artictern-visit-review',subject:sub??dashboard,expiresIn:60,jwtid:randomUUID(),...options});}
async function run(request,signed=token(request)){request.get=()=>`Bearer ${signed}`;const next=jest.fn();await auth(request,{},next);return next.mock.calls[0][0];}
beforeEach(()=>{query.mockReset().mockResolvedValue({rows:[{backend_user_id:reviewer}]});process.env.VISIT_REVIEW_DASHBOARD_PUBLIC_KEY=publicKey.export({type:'spki',format:'pem'});process.env.VISIT_REVIEW_DASHBOARD_ISSUER=issuer;process.env.VISIT_REVIEW_ADMIN_USER_IDS=reviewer;});
afterAll(()=>{for(const k of ['VISIT_REVIEW_DASHBOARD_PUBLIC_KEY','VISIT_REVIEW_DASHBOARD_ISSUER','VISIT_REVIEW_ADMIN_USER_IDS']){if(original[k]===undefined)delete process.env[k];else process.env[k]=original[k];}});
test('valid service token binds to mapped reviewer and records external identity',async()=>{
  const r=req();expect(await run(r)).toBeUndefined();expect(r.user).toEqual({id:reviewer});expect(r.visitReviewDashboard).toEqual({issuer,userId:dashboard});
  expect(query.mock.calls[0][0]).toContain("u.status='ACTIVE'");
});
test('GET digest ignores empty parsed body and normalizes query order; JSON key order is canonical',()=>{
  expect(requestDigest(req())).toBe(requestDigest({...req(),originalUrl:'/api/v1/integrations/dashboard/visit-verifications?status=PENDING&limit=20',body:undefined}));
  expect(requestDigest({...req(),method:'POST',body:{b:2,a:1}})).toBe(requestDigest({...req(),method:'POST',body:{a:1,b:2}}));
});
test.each([{role:'verifier'},{type:'access'},{scope:'admin'},{sub:'not-a-uuid'},{iat:Math.floor(Date.now()/1000)+300}])('invalid claims denied %p',async claims=>{
  const r=req();const signed=token(r,claims);expect((await run(r,signed)).statusCode).toBe(401);expect(query).not.toHaveBeenCalled();
});
test('bad signatures, issuer, audience, expiry, long lifetime and symmetric tokens are rejected',async()=>{
  const r=req();for(const signed of [token(r,{},other.privateKey),token(r,{},privateKey,{issuer:'other'}),token(r,{},privateKey,{audience:'mobile'}),
    token(r,{},privateKey,{expiresIn:-20}),token(r,{},privateKey,{expiresIn:3600}),jwt.sign({sub:dashboard},'secret')]){
    expect((await run(r,signed)).statusCode).toBe(401);
  }
});
test('token cannot cross path, query, method or review body',async()=>{
  const r={...req(),method:'POST',body:{decision:'VERIFIED',evidenceAssetId:randomUUID()}};const signed=token(r);
  for(const changed of [{...r,method:'GET'},{...r,originalUrl:r.originalUrl+'&limit=1'},{...r,originalUrl:r.originalUrl.replace('visit-verifications','other')},{...r,body:{...r.body,decision:'REJECTED'}}])expect((await run(changed,signed)).statusCode).toBe(401);
});
test('missing/disabled mapping or nonallowlisted backend reviewer is forbidden',async()=>{
  query.mockResolvedValue({rows:[]});expect((await run(req())).statusCode).toBe(403);
  query.mockResolvedValue({rows:[{backend_user_id:randomUUID()}]});expect((await run(req())).statusCode).toBe(403);
});
test('unconfigured/invalid signing config fails closed and never grants auth',async()=>{
  delete process.env.VISIT_REVIEW_DASHBOARD_PUBLIC_KEY;expect((await run(req(),'missing')).statusCode).toBe(503);
  process.env.VISIT_REVIEW_DASHBOARD_PUBLIC_KEY='invalid';expect((await run(req(),'missing')).statusCode).toBe(503);
});
