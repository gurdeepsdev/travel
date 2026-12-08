import { Router } from 'express';
import Auth from '../../middleware/auth.middleware.js';
import validate from '../../middleware/validate.middleware.js';
import Response from '../../core/response/index.js';
import { feedSearchSchema, chatSearchSchema } from './search.validation.js';
import { searchFeed, searchChat } from './search.service.js';
const router=Router();
for(const [path,schema,service] of [['/explore/search',feedSearchSchema,searchFeed],['/chat/search',chatSearchSchema,searchChat]]) {
  router.get(path,Auth.authenticate,validate(schema),async(req,res,next)=>{
    try {res.set('Cache-Control','private, no-store');return Response.success(res,await service(req.user.id,req.validated.query),'Search results fetched successfully.');}
    catch(error){return next(error);}
  });
}
export default router;
