import {jest} from '@jest/globals';
const send=jest.fn(),check=jest.fn(),services=jest.fn(()=>({verifications:{create:send},verificationChecks:{create:check}}));
const factory=jest.fn(()=>({verify:{v2:{services}}}));
jest.unstable_mockModule('twilio',()=>({default:factory}));
const {default:provider}=await import('../../../src/modules/users/phone/profile-phone.provider.js');
const reference='VE'+'1'.repeat(32);
const original={...process.env};
beforeEach(()=>{
  jest.clearAllMocks();
  process.env={...original,PROFILE_PHONE_OTP_PROVIDER:'twilio',PROFILE_PHONE_TWILIO_ACCOUNT_SID:'AC'+'1'.repeat(32),
    PROFILE_PHONE_TWILIO_AUTH_TOKEN:'private-token',PROFILE_PHONE_TWILIO_VERIFY_SERVICE_SID:'VA'+'2'.repeat(32)};
  send.mockResolvedValue({sid:reference,status:'pending'});
  check.mockResolvedValue({sid:reference,status:'approved'});
});
afterAll(()=>{process.env=original;});
test('SMS send uses dedicated credentials, bounded timeout and no retries',async()=>{
  expect(await provider.send('+919876543210')).toEqual({reference,expiresAt:expect.any(Date)});
  expect(factory).toHaveBeenCalledWith(process.env.PROFILE_PHONE_TWILIO_ACCOUNT_SID,'private-token',{timeout:5000,autoRetry:false,maxRetries:0});
  expect(send).toHaveBeenCalledWith({to:'+919876543210',channel:'sms'});
});
test('verification binds the exact verification SID, never just the destination',async()=>{
  expect(await provider.verify(reference,'123456')).toBe(true);
  expect(check).toHaveBeenCalledWith({verificationSid:reference,code:'123456'});
  check.mockResolvedValueOnce({sid:reference,status:'pending'});
  expect(await provider.verify(reference,'000000')).toBe(false);
});
test.each(['PROFILE_PHONE_OTP_PROVIDER','PROFILE_PHONE_TWILIO_ACCOUNT_SID','PROFILE_PHONE_TWILIO_AUTH_TOKEN','PROFILE_PHONE_TWILIO_VERIFY_SERVICE_SID'])('missing %s fails closed',async key=>{
  delete process.env[key];
  await expect(provider.send('+919876543210')).rejects.toMatchObject({statusCode:503});
  expect(factory).not.toHaveBeenCalled();
});
test('login Verify service cannot be reused',()=>{
  process.env.TWILIO_VERIFY_SERVICE_SID=process.env.PROFILE_PHONE_TWILIO_VERIFY_SERVICE_SID;
  expect(()=>provider.assertConfigured()).toThrow('Phone verification delivery is unavailable.');
});
test.each([{status:404},{code:60202}])('expired/exhausted verification is invalid %j',async error=>{
  check.mockRejectedValueOnce(error);expect(await provider.verify(reference,'123456')).toBe(false);
});
test('provider errors are sanitized and malformed results cannot approve',async()=>{
  send.mockRejectedValueOnce(Error('private-token secret OTP'));
  await expect(provider.send('+919876543210')).rejects.toMatchObject({message:'Phone verification delivery is unavailable.',statusCode:503});
  check.mockResolvedValueOnce({sid:'different',status:'approved'});
  await expect(provider.verify(reference,'123456')).rejects.toMatchObject({statusCode:503});
});
