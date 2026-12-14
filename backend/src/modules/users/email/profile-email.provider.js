import axios from 'axios';
import AppError from '../../../core/errors/app-error.js';

const unavailable = () => new AppError({code:'USER.EMAIL_DELIVERY_UNAVAILABLE',
  message:'Email verification delivery is unavailable.',statusCode:503});

function configuration() {
  const base=process.env.PROFILE_EMAIL_OTP_BASE_URL?.trim();
  const key=process.env.PROFILE_EMAIL_OTP_API_KEY?.trim();
  try {
    const url=new URL(base);
    if(process.env.PROFILE_EMAIL_OTP_PROVIDER!=='simpleverify'||!key||
      url.protocol!=='https:'||url.username||url.password||url.search||url.hash)throw Error();
    return {base:base.replace(/\/+$/,''),options:{headers:{'X-API-KEY':key},
      timeout:5000,maxRedirects:0,maxContentLength:65536}};
  } catch {throw unavailable();}
}

export default {
  assertConfigured:configuration,
  async send(email) {
    const {base,options}=configuration();
    try {
      const {data}=await axios.post(`${base}/verify/send`,{type:'email',destination:email},options);
      const result=data?.data;
      const expiresAt=new Date(result?.expires_at);
      if(typeof result?.verification_id!=='string'||!result.verification_id||
        result.verification_id.length>200||!Number.isFinite(expiresAt.getTime())||
        expiresAt.getTime()<=Date.now())throw Error();
      return {reference:result.verification_id,expiresAt};
    } catch {throw unavailable();}
  },
  async verify(reference,otp) {
    const {base,options}=configuration();
    try {
      const {data}=await axios.post(`${base}/verify/check`,{verification_id:reference,code:otp},options);
      if(typeof data?.data?.valid!=='boolean')throw Error();
      return data.data.valid;
    } catch {throw unavailable();}
  },
};
