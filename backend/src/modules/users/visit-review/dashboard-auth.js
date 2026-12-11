import jwt from 'jsonwebtoken';
import {createHash,createPublicKey} from 'node:crypto';
import Database from '../../../database/database-manager.js';
import AppError from '../../../core/errors/app-error.js';
const fail=(statusCode,code,message)=>new AppError({statusCode,code:`VISIT_REVIEW.${code}`,message});
const canonical=value=>JSON.stringify(value&&typeof value==='object'&&!Array.isArray(value)
  ? Object.fromEntries(Object.keys(value).sort().map(k=>[k,JSON.parse(canonical(value[k]))])):value);
export function requestDigest(req){
  const url=new URL(req.originalUrl,'https://backend.invalid');url.searchParams.sort();
  return createHash('sha256').update(JSON.stringify([req.method.toUpperCase(),url.pathname,url.searchParams.toString(),canonical(req.method==='GET'?null:req.body??null)])).digest('hex');
}
export async function authenticateDashboardReviewer(req,_res,next){
  try{
    const pem=process.env.VISIT_REVIEW_DASHBOARD_PUBLIC_KEY?.replace(/\\n/g,'\n');
    const issuer=process.env.VISIT_REVIEW_DASHBOARD_ISSUER?.trim();
    if(!pem||!issuer)throw fail(503,'DASHBOARD_NOT_CONFIGURED','Dashboard review integration is not configured.');
    let key;try{key=createPublicKey(pem);if(key.asymmetricKeyType!=='rsa'||key.asymmetricKeyDetails.modulusLength<2048)throw Error();}
    catch{throw fail(503,'DASHBOARD_NOT_CONFIGURED','Dashboard review integration is not configured.');}
    const header=req.get('Authorization')??'';
    let payload;
    try{
      if(!header.startsWith('Bearer ')||header.length>8192)throw Error();
      payload=jwt.verify(header.slice(7),key,{algorithms:['RS256'],issuer,audience:'artictern-visit-review',maxAge:'90s',clockTolerance:5});
      if(payload.type!=='visit-review-service'||payload.role!=='admin'||typeof payload.sub!=='string'||
        !/^[1-9]\d{0,9}$/.test(payload.sub)||Number(payload.sub)>2147483647||!Number.isInteger(payload.iat)||!Number.isInteger(payload.exp)||
        payload.exp-payload.iat>90||payload.iat>Date.now()/1000+5||payload.requestHash!==requestDigest(req)||
        typeof payload.jti!=='string'||!payload.jti||payload.scope!=='visit-review:read visit-review:write')throw Error();
    }catch{throw fail(401,'DASHBOARD_TOKEN_INVALID','Invalid or expired dashboard service token.');}
    const {rows:[mapping]}=await Database.query(`SELECT r.backend_user_id FROM users.visit_review_dashboard_reviewers r
      JOIN auth.users u ON u.id=r.backend_user_id AND u.status='ACTIVE'
      WHERE r.issuer=$1 AND r.dashboard_user_id=$2 AND r.is_active IS TRUE`,[issuer,payload.sub]);
    const allowlist=(process.env.VISIT_REVIEW_ADMIN_USER_IDS??'').split(',').map(v=>v.trim()).filter(Boolean);
    if(!mapping||!allowlist.includes(mapping.backend_user_id))throw fail(403,'FORBIDDEN','Dashboard reviewer mapping is unavailable.');
    req.user={id:mapping.backend_user_id};
    req.visitReviewDashboard={issuer,userId:payload.sub};next();
  }catch(error){next(error);}
}
