import {z} from 'zod';
import validate from '../../middleware/validate.middleware.js';
import Response from '../../core/response/index.js';
import {setNotificationPresence} from './chat-notifications.service.js';

export function registerNotificationPresenceRoutes(router){
  router.put('/conversations/:conversationId/presence',validate(z.object({
    params:z.object({conversationId:z.string().uuid()}).strict(),query:z.object({}).strict(),
    body:z.object({active:z.boolean()}).strict(),
  })),async(req,res,next)=>{
    try{return Response.success(res,await setNotificationPresence(req.user.id,req.session.id,
      req.validated.params.conversationId,req.validated.body.active),'Conversation presence updated.');}
    catch(error){return next(error);}
  });
}
