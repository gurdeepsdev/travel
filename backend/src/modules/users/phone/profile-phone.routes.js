import {Router} from 'express';
import {z} from 'zod';
import Auth from '../../../middleware/auth.middleware.js';
import validate from '../../../middleware/validate.middleware.js';
import Response from '../../../core/response/index.js';
import service from './profile-phone.service.js';
import {normalizePhone} from './profile-phone.validation.js';

const phone=z.string().max(32).refine(value=>Boolean(normalizePhone(value)),'Invalid phone number').transform(normalizePhone);
export const sendSchema=z.object({body:z.object({phone}).strict()});
export const verifySchema=z.object({body:z.object({phone,challengeId:z.uuid(),otp:z.string().regex(/^\d{6}$/)}).strict()});
const router=Router();
router.post('/me/phone/send-otp',Auth.authenticate,validate(sendSchema),async(req,res,next)=>{
  try{return Response.success(res,await service.send(req.user.id,req.validated.body.phone),'Verification code sent successfully.');}
  catch(error){next(error);}
});
router.post('/me/phone/verify-otp',Auth.authenticate,validate(verifySchema),async(req,res,next)=>{
  try{return Response.success(res,await service.verify(req.user.id,req.validated.body),'Phone verified successfully.');}
  catch(error){next(error);}
});
export default router;
