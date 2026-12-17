import jwt from 'jsonwebtoken';
import {createPublicKey} from 'node:crypto';
import AppError from '../../../core/errors/app-error.js';
import {requestDigest} from '../visit-review/dashboard-auth.js';
export const fail=(statusCode,code,message)=>new AppError({statusCode,code:`DASHBOARD_USERS.${code}`,message});
export function authenticateDashboardAppUsers(req,_res,next){
  try{
    let key;const issuer=process.env.APP_USERS_DASHBOARD_ISSUER?.trim();
    try{key=createPublicKey(process.env.APP_USERS_DASHBOARD_PUBLIC_KEY?.replace(/\\n/g,'\n'));
      if(!issuer||issuer.length>200||key.asymmetricKeyType!=='rsa'||key.asymmetricKeyDetails.modulusLength<2048)throw Error();}
    catch{throw fail(503,'NOT_CONFIGURED','Dashboard app users integration is not configured.');}
    try{
      const header=req.get('Authorization')??'';
      if(!header.startsWith('Bearer ')||header.length>8192)throw Error();
      const p=jwt.verify(header.slice(7),key,{algorithms:['RS256'],issuer,audience:'artictern-app-users',maxAge:'90s',clockTolerance:5});
      if(p.type!=='app-users-service'||p.role!=='admin'||p.scope!=='app-users:read'||
        typeof p.sub!=='string'||!/^[1-9]\d{0,9}$/.test(p.sub)||Number(p.sub)>2147483647||
        !Number.isInteger(p.iat)||!Number.isInteger(p.exp)||p.exp<=p.iat||p.exp-p.iat>90||p.iat>Date.now()/1000+5||
        typeof p.jti!=='string'||!p.jti||p.requestHash!==requestDigest(req))throw Error();
      req.dashboardAppUser={issuer,dashboardUserId:p.sub};
    }catch{throw fail(401,'INVALID_TOKEN','Invalid or expired dashboard service token.');}
    next();
  }catch(error){next(error);}
}
