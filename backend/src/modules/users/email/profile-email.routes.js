import {Router} from 'express';
import {z} from 'zod';
import Auth from '../../../middleware/auth.middleware.js';
import validate from '../../../middleware/validate.middleware.js';
import Response from '../../../core/response/index.js';
import service from './profile-email.service.js';

const email=z.string().trim().max(254).email().transform(value=>value.toLowerCase());
export const sendSchema=z.object({body:z.object({email}).strict()});
export const verifySchema=z.object({body:z.object({email,challengeId:z.uuid(),otp:z.string().regex(/^\d{6}$/)}).strict()});
const router=Router();
router.post('/me/email/send-otp',Auth.authenticate,validate(sendSchema),async(req,res,next)=>{
  try {return Response.success(res,await service.send(req.user.id,req.validated.body.email),'Verification code sent successfully.');}
  catch(error){next(error);}
});
router.post('/me/email/verify-otp',Auth.authenticate,validate(verifySchema),async(req,res,next)=>{
  try {return Response.success(res,await service.verify(req.user.id,req.validated.body),'Email verified successfully.');}
  catch(error){next(error);}
});
export default router;
