import {jest} from '@jest/globals';
const post=jest.fn();
jest.unstable_mockModule('axios',()=>({default:{post}}));
const {default:provider}=await import('../../../src/modules/users/email/profile-email.provider.js');
const keys=['PROFILE_EMAIL_OTP_PROVIDER','PROFILE_EMAIL_OTP_BASE_URL','PROFILE_EMAIL_OTP_API_KEY'];
const original=keys.map(key=>process.env[key]);
beforeEach(()=>{
  post.mockReset();
  process.env.PROFILE_EMAIL_OTP_PROVIDER='simpleverify';
  process.env.PROFILE_EMAIL_OTP_BASE_URL='https://email.example.test/v1';
  process.env.PROFILE_EMAIL_OTP_API_KEY='private-test-key';
});
afterAll(()=>keys.forEach((key,i)=>{if(original[i]===undefined)delete process.env[key];else process.env[key]=original[i];}));
test('email delivery is separate from login providers and omits provider test codes',async()=>{
  post.mockResolvedValue({data:{data:{verification_id:'ref',expires_at:new Date(Date.now()+300000).toISOString(),test:{code:'123456'}}}});
  const result=await provider.send('person@example.test');
  expect(result).toEqual({reference:'ref',expiresAt:expect.any(Date)});
  expect(post).toHaveBeenCalledWith('https://email.example.test/v1/verify/send',
    {type:'email',destination:'person@example.test'},expect.objectContaining({timeout:5000,maxRedirects:0,maxContentLength:65536}));
  expect(JSON.stringify(result)).not.toContain('123456');
});
test.each([true,false])('verification uses the exact challenge reference and returns %s',async valid=>{
  post.mockResolvedValue({data:{data:{valid}}});
  expect(await provider.verify('ref','123456')).toBe(valid);
  expect(post.mock.calls[0][1]).toEqual({verification_id:'ref',code:'123456'});
});
test.each(keys)('missing %s fails closed without network traffic',async key=>{
  delete process.env[key];await expect(provider.send('x@example.test')).rejects.toMatchObject({statusCode:503});
  expect(post).not.toHaveBeenCalled();
});
test.each(['http://email.example.test','https://user:password@email.example.test','https://email.example.test?key=x'])('unsafe URL %s is rejected',async url=>{
  process.env.PROFILE_EMAIL_OTP_BASE_URL=url;
  await expect(provider.send('x@example.test')).rejects.toMatchObject({statusCode:503});expect(post).not.toHaveBeenCalled();
});
test('unsupported/fake provider cannot verify',async()=>{
  process.env.PROFILE_EMAIL_OTP_PROVIDER='fake';
  await expect(provider.verify('ref','123456')).rejects.toMatchObject({statusCode:503});expect(post).not.toHaveBeenCalled();
});
test.each([{}, {data:{verification_id:'ref',expires_at:'bad'}},{data:{verification_id:'ref',expires_at:'2000-01-01'}}])('malformed send result is rejected',async data=>{
  post.mockResolvedValue({data});await expect(provider.send('x@example.test')).rejects.toMatchObject({statusCode:503});
});
test('network errors never expose credentials or provider response',async()=>{
  post.mockRejectedValue(Error('private-test-key'));
  for(const operation of [()=>provider.send('x@example.test'),()=>provider.verify('ref','123456')]){
    try{await operation();throw Error('expected failure');}catch(error){expect(error.statusCode).toBe(503);expect(JSON.stringify(error)).not.toContain('private-test-key');}
  }
});
