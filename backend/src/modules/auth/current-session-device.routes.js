import {Router} from 'express';
import {z} from 'zod';
import Auth from '../../middleware/auth.middleware.js';
import validate from '../../middleware/validate.middleware.js';
import Response from '../../core/response/index.js';
import service from './services/current-session-device.service.js';

const label=max=>z.string().refine(value=>!/[\x00-\x1f\x7f]/.test(value),'Control characters are not allowed.')
  .transform(value=>value.trim()).pipe(z.string().min(1).max(max));
export const updateDeviceSchema=z.object({
  params:z.object({}).strict(),query:z.object({}).strict(),
  body:z.object({deviceName:label(50).optional(),deviceType:label(100).optional()}).strict()
    .refine(value=>Object.keys(value).length>0,'Provide deviceName or deviceType.'),
});
const router=Router();
router.patch('/sessions/current/device',Auth.authenticate,validate(updateDeviceSchema),async(req,res,next)=>{
  try {
    const result=await service.update({sessionId:req.session.id,userId:req.user.id,...req.validated.body});
    return Response.success(res,result,'Session device details updated successfully.');
  }catch(error){return next(error);}
});
export default router;
