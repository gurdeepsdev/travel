import {Router} from 'express';
import Auth from '../../middleware/auth.middleware.js';
import validate from '../../middleware/validate.middleware.js';
import Response from '../../core/response/index.js';
import repository from './support.repository.js';
import * as V from './support.validation.js';
export function createSupportRouter({authenticate=Auth.authenticate,service=repository}={}){
  const router=Router();
  router.use(authenticate,(_req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
  for(const [method,path,action,schema,message]of [
    ['post','/','CREATE',V.createSchema,'Support ticket created successfully.'],
    ['get','/','LIST',V.listSchema,'Support tickets fetched successfully.'],
    ['get','/:ticketId','DETAIL',V.detailSchema,'Support ticket fetched successfully.'],
    ['post','/:ticketId/replies','REPLY',V.replySchema,'Support reply sent successfully.'],
  ])router[method](path,validate(schema),async(req,res,next)=>{
    try{
      const data=await service.execute(req.user.id,action,{ticketId:req.validated.params.ticketId??null,query:req.validated.query,input:req.validated.body});
      return data.created?Response.created(res,data,message):Response.success(res,data,
        data.created===false?'Support request already processed.':message);
    }catch(error){next(error);}
  });
  return router;
}
export default createSupportRouter();
