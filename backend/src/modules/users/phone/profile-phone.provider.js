import twilio from 'twilio';
import AppError from '../../../core/errors/app-error.js';

const unavailable=()=>new AppError({code:'USER.PHONE_DELIVERY_UNAVAILABLE',message:'Phone verification delivery is unavailable.',statusCode:503});
function configuration(){
  const account=process.env.PROFILE_PHONE_TWILIO_ACCOUNT_SID?.trim();
  const token=process.env.PROFILE_PHONE_TWILIO_AUTH_TOKEN?.trim();
  const service=process.env.PROFILE_PHONE_TWILIO_VERIFY_SERVICE_SID?.trim();
  if(process.env.PROFILE_PHONE_OTP_PROVIDER!=='twilio'||!/^AC[0-9a-f]{32}$/i.test(account||'')||!token||
    !/^VA[0-9a-f]{32}$/i.test(service||'')||service===process.env.TWILIO_VERIFY_SERVICE_SID?.trim())throw unavailable();
  return {account,token,service};
}
function client(config){return twilio(config.account,config.token,{timeout:5000,autoRetry:false,maxRetries:0}).verify.v2.services(config.service);}
export default {
  assertConfigured:configuration,
  async send(phone){
    const config=configuration();
    try{
      const result=await client(config).verifications.create({to:phone,channel:'sms'});
      if(!/^VE[0-9a-f]{32}$/i.test(result.sid||'')||result.status!=='pending')throw Error();
      return {reference:result.sid,expiresAt:new Date(Date.now()+300000)};
    }catch{throw unavailable();}
  },
  async verify(reference,otp){
    const config=configuration();
    try{
      const result=await client(config).verificationChecks.create({verificationSid:reference,code:otp});
      if(result.sid!==reference||!['approved','pending'].includes(result.status))throw Error();
      return result.status==='approved';
    }catch(error){
      if(error.status===404||error.code===60202)return false;
      throw unavailable();
    }
  },
};
