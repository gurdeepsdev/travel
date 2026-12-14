import jwt from 'jsonwebtoken';
import {createPublicKey} from 'node:crypto';
import {z} from 'zod';
import Database from '../../../database/database-manager.js';
import AppError from '../../../core/errors/app-error.js';
import {requestDigest} from '../visit-review/dashboard-auth.js';
const fail=(statusCode,code,message)=>new AppError({statusCode,code:`ACCOUNT_DELETION.${code}`,message});
export function requireAccountDeletionAdmin(req,_res,next) {
  const ids=(process.env.ACCOUNT_DELETION_ADMIN_USER_IDS??'').split(',').map(v=>v.trim()).filter(Boolean);
  if(!ids.length||ids.some(id=>!z.uuid().safeParse(id).success)||!ids.includes(req.user?.id))
    return next(fail(403,'FORBIDDEN','Account deletion review administrator access is required.'));
  next();
}
export async function authenticateAccountDeletionDashboard(req,_res,next) {
  try {
    const pem=process.env.ACCOUNT_DELETION_DASHBOARD_PUBLIC_KEY?.replace(/\\n/g,'\n');
    const issuer=process.env.ACCOUNT_DELETION_DASHBOARD_ISSUER?.trim();
    let key;
    try{if(!pem||!issuer)throw Error();key=createPublicKey(pem);
      if(key.asymmetricKeyType!=='rsa'||key.asymmetricKeyDetails.modulusLength<2048)throw Error();}
    catch{throw fail(503,'DASHBOARD_NOT_CONFIGURED','Account deletion dashboard integration is not configured.');}
    let payload;
    try {
      const header=req.get('Authorization')??'';
      if(!header.startsWith('Bearer ')||header.length>8192)throw Error();
      payload=jwt.verify(header.slice(7),key,{algorithms:['RS256'],issuer,audience:'artictern-account-deletion',maxAge:'90s',clockTolerance:5});
      if(payload.type!=='account-deletion-service'||payload.role!=='admin'||
        payload.scope!=='account-deletion:read account-deletion:review'||
        typeof payload.sub!=='string'||!/^[1-9]\d{0,9}$/.test(payload.sub)||Number(payload.sub)>2147483647||
        !Number.isInteger(payload.iat)||!Number.isInteger(payload.exp)||payload.exp<=payload.iat||
        payload.exp-payload.iat>90||payload.iat>Date.now()/1000+5||
        typeof payload.jti!=='string'||!payload.jti||payload.requestHash!==requestDigest(req))throw Error();
    } catch {throw fail(401,'DASHBOARD_TOKEN_INVALID','Invalid or expired dashboard service token.');}
    const {rows:[mapping]}=await Database.query(`SELECT r.backend_user_id FROM users.account_deletion_dashboard_reviewers r
      JOIN auth.users u ON u.id=r.backend_user_id AND u.status='ACTIVE'
      WHERE r.issuer=$1 AND r.dashboard_user_id=$2 AND r.is_active IS TRUE`,[issuer,payload.sub]);
    if(!mapping)throw fail(403,'FORBIDDEN','Dashboard reviewer mapping is unavailable.');
    req.user={id:mapping.backend_user_id};req.accountDeletionDashboard={issuer,userId:payload.sub};next();
  } catch(error){next(error);}
}
