import validate from '../../middleware/validate.middleware.js';
import Response from '../../core/response/index.js';
import {listMessageReactionsSchema} from './chat-message-reactions.validation.js';
import {listMessageReactions} from './chat-message-reactions.service.js';

export function registerMessageReactionRoutes(router) {
  router.get('/conversations/:conversationId/messages/:messageId/reactions',validate(listMessageReactionsSchema),async(req,res,next)=>{
    try {
      const {conversationId,messageId}=req.validated.params;
      const result=await listMessageReactions(req.user.id,conversationId,messageId,req.validated.query);
      return Response.success(res,result,'Message reactions fetched successfully.');
    }catch(error){return next(error);}
  });
}
