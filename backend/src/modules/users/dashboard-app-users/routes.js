import {Router} from 'express';
import validate from '../../../middleware/validate.middleware.js';
import Response from '../../../core/response/index.js';
import {authenticateDashboardAppUsers} from './auth.js';
import * as V from './validation.js';
import repository from './repository.js';
const router=Router();
router.use(authenticateDashboardAppUsers,(_req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
for(const [path,action,schema]of [['/','LIST',V.listSchema],['/:userId','OVERVIEW',V.overviewSchema],['/:userId/posts','POSTS',V.contentSchema],['/:userId/itineraries','ITINERARIES',V.contentSchema]]){
  router.get(path,validate(schema),async(req,res,next)=>{
    try{return Response.success(res,await repository.read(req.dashboardAppUser,action,req.validated.params.userId,req.validated.query),'App user data fetched successfully.');}
    catch(error){next(error);}
  });
}
export default router;
