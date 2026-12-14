import {jest} from '@jest/globals';
import jwt from 'jsonwebtoken';
import {generateKeyPairSync,randomUUID} from 'node:crypto';
const query=jest.fn();
jest.unstable_mockModule('../../../src/database/database-manager.js',()=>({default:{query}}));
const {authenticateAccountDeletionDashboard:auth,requireAccountDeletionAdmin:gate}=await import('../../../src/modules/users/account-deletion/dashboard-auth.js');
const {requestDigest}=await import('../../../src/modules/users/visit-review/dashboard-auth.js');
const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048}),other=generateKeyPairSync('rsa',{modulusLength:2048});
const reviewer=randomUUID(),issuer='account-review-uat';
const keys=['ACCOUNT_DELETION_DASHBOARD_PUBLIC_KEY','ACCOUNT_DELETION_DASHBOARD_ISSUER','ACCOUNT_DELETION_ADMIN_USER_IDS'];
const originals=keys.map(k=>process.env[k]);
const req=()=>({method:'GET',originalUrl:'/api/v1/integrations/dashboard/account-deletion-requests?status=PENDING&limit=20',body:{}});
const token=(request,claims={},options={},key=privateKey)=>jwt.sign({type:'account-deletion-service',role:'admin',
  scope:'account-deletion:read account-deletion:review',requestHash:requestDigest(request),...claims},key,
{algorithm:'RS256',issuer,audience:'artictern-account-deletion',subject:'1',expiresIn:60,jwtid:randomUUID(),...options});
const run=async(request,signed=token(request))=>{request.get=()=>`Bearer ${signed}`;const next=jest.fn();await auth(request,{},next);return next.mock.calls[0]?.[0];};
beforeEach(()=>{query.mockReset().mockResolvedValue({rows:[{backend_user_id:reviewer}]});
  process.env.ACCOUNT_DELETION_DASHBOARD_PUBLIC_KEY=publicKey.export({type:'spki',format:'pem'});
  process.env.ACCOUNT_DELETION_DASHBOARD_ISSUER=issuer;process.env.ACCOUNT_DELETION_ADMIN_USER_IDS=reviewer;
});
afterAll(()=>keys.forEach((key,i)=>{if(originals[i]===undefined)delete process.env[key];else process.env[key]=originals[i];}));
test('request-bound service token uses only account-deletion mapping and records dashboard identity',async()=>{
  const r=req();expect(await run(r)).toBeUndefined();expect(r.user).toEqual({id:reviewer});
  expect(r.accountDeletionDashboard).toEqual({issuer,userId:'1'});
  expect(query.mock.calls[0][0]).toContain('account_deletion_dashboard_reviewers');
  expect(query.mock.calls[0][0]).toContain("u.status='ACTIVE'");
  const next=jest.fn();gate(r,{},next);expect(next).toHaveBeenCalledWith();
});
test.each([{type:'visit-review-service'},{scope:'visit-review:read visit-review:write'},{role:'verifier'},
  {sub:'0'},{sub:'2147483648'},{iat:Math.floor(Date.now()/1000)+100}])('rejects wrong claims %j',async claims=>{
  const r=req(),{sub,...rest}=claims;
  expect((await run(r,token(r,rest,sub?{subject:sub}:{}))).statusCode).toBe(401);expect(query).not.toHaveBeenCalled();
});
test('wrong signature, issuer, audience, long/expired tokens and HS tokens are denied',async()=>{
  const r=req();for(const signed of [token(r,{}, {},other.privateKey),token(r,{}, {issuer:'other'}),
    token(r,{}, {audience:'artictern-visit-review'}),token(r,{}, {expiresIn:300}),token(r,{}, {expiresIn:-20}),jwt.sign({sub:'1'},'secret')])
    expect((await run(r,signed)).statusCode).toBe(401);
});
test('tokens cannot cross request path, action, query, method or body',async()=>{
  const r={...req(),method:'POST',originalUrl:'/api/v1/integrations/dashboard/account-deletion-requests/'+randomUUID()+'/approve',body:{message:'Reviewed'}};
  const signed=token(r);
  for(const changed of [{...r,method:'GET'},{...r,body:{message:'Changed'}},
    {...r,originalUrl:r.originalUrl.replace('/approve','/reject')},{...r,originalUrl:r.originalUrl+'?limit=1'}])
    expect((await run(changed,signed)).statusCode).toBe(401);
});
test('missing mapping, disabled integration and absent/malformed allowlist fail closed',async()=>{
  query.mockResolvedValue({rows:[]});expect((await run(req())).statusCode).toBe(403);
  delete process.env.ACCOUNT_DELETION_DASHBOARD_PUBLIC_KEY;expect((await run(req(),'missing')).statusCode).toBe(503);
  for(const value of ['',randomUUID(),'not-uuid']){
    process.env.ACCOUNT_DELETION_ADMIN_USER_IDS=value;const next=jest.fn();gate({user:{id:reviewer}},{},next);
    expect(next.mock.calls[0][0].statusCode).toBe(403);
  }
});
