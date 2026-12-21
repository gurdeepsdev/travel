import {Router} from 'express';
import validate from '../../../middleware/validate.middleware.js';
import Response from '../../../core/response/index.js';
import {authenticateDashboardModeration} from './auth.js';
import {actionSchema} from './validation.js';
import repository from './repository.js';
const router=Router();
router.use(authenticateDashboardModeration,(_req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
router.post('/:targetType/:targetId/actions',validate(actionSchema),async(req,res,next)=>{
  try{const {targetType,targetId}=req.validated.params;
    return Response.success(res,await repository.execute(req.dashboardModeration,targetType,targetId,req.validated.body),'Moderation action processed successfully.');
  }catch(error){next(error);}
});
export default router;
