import {Router} from 'express';
import validate from '../../../middleware/validate.middleware.js';
import Response from '../../../core/response/index.js';
import {authenticateDashboardReports} from './auth.js';
import * as V from './validation.js';
import repository from './repository.js';
const router=Router();
router.use(authenticateDashboardReports,(_req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
router.get('/users/:userId/history',validate(V.historySchema),async(req,res,next)=>{
  try{return Response.success(res,await repository.execute(req.dashboardReport,'HISTORY',undefined,req.validated.params.userId,req.validated.query),'User report history fetched successfully.');}
  catch(error){next(error);}
});
for(const [method,path,action,schema]of [['get','/','LIST',V.listSchema],['get','/:reportType/:reportId','DETAIL',V.detailSchema],['patch','/:reportType/:reportId/review','REVIEW',V.reviewSchema]]){
  router[method](path,validate(schema),async(req,res,next)=>{
    try{const {reportType,reportId}=req.validated.params;
      return Response.success(res,await repository.execute(req.dashboardReport,action,reportType,reportId,req.validated.query,req.validated.body),'Report management request successful.');
    }catch(error){next(error);}
  });
}
export default router;
