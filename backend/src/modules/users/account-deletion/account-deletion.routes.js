import {Router} from 'express';
import Auth from '../../../middleware/auth.middleware.js';
import validate from '../../../middleware/validate.middleware.js';
import Response from '../../../core/response/index.js';
import repository from './account-deletion.repository.js';
import {createSchema,listSchema,reviewSchema} from './account-deletion.validation.js';
import {requireAccountDeletionAdmin} from './dashboard-auth.js';
export const appRouter=Router();
appRouter.use(Auth.authenticate,(_req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
appRouter.post('/',validate(createSchema),async(req,res,next)=>{
  try{return Response.created(res,await repository.create(req.user.id,req.validated.body),'Account deletion request sent successfully.');}
  catch(error){next(error);}
});
appRouter.get('/',validate(listSchema),async(req,res,next)=>{
  try{return Response.success(res,await repository.list({...req.validated.query,userId:req.user.id}),'Account deletion requests fetched successfully.');}
  catch(error){next(error);}
});
export function createAdminRouter(authenticate=Auth.authenticate) {
  const router=Router();
  router.use(authenticate,requireAccountDeletionAdmin,(_req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
  router.get('/',validate(listSchema),async(req,res,next)=>{
    try{return Response.success(res,await repository.list({...req.validated.query,status:req.validated.query.status??'PENDING',admin:true}),'Account deletion requests fetched successfully.');}
    catch(error){next(error);}
  });
  for(const [path,decision] of [['approve','APPROVED'],['reject','REJECTED']])router.post(`/:requestId/${path}`,validate(reviewSchema),async(req,res,next)=>{
    try{return Response.success(res,await repository.review({id:req.validated.params.requestId,decision,
      message:req.validated.body.message,reviewerId:req.user.id,dashboardReviewer:req.accountDeletionDashboard}),
    'Account deletion request reviewed successfully. No account was deleted.');}catch(error){next(error);}
  });
  return router;
}
