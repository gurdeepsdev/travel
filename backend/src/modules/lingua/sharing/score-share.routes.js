import {Router} from 'express';
import {rateLimit} from 'express-rate-limit';
import Auth from '../../../middleware/auth.middleware.js';
import validate from '../../../middleware/validate.middleware.js';
import Response from '../../../core/response/index.js';
import repository from './score-share.repository.js';
import {ownedSchema,publicSchema} from './score-share.validation.js';
import {presentShare,shareOrigin,shareHTML,renderCard} from './score-share.presentation.js';
const privacy=(_req,res,next)=>{res.set({'Cache-Control':'private, no-store','X-Robots-Tag':'noindex, nofollow, noarchive','Referrer-Policy':'no-referrer'});next();};
export function createScoreShareRouter({service=repository,authenticate=Auth.authenticate,render=renderCard,limiter}={}){
  const router=Router(),publicLimit=limiter??rateLimit({windowMs:60000,limit:120,standardHeaders:'draft-8',legacyHeaders:false});
  router.post('/attempts/:attemptId/share',authenticate,privacy,validate(ownedSchema),async(req,res,next)=>{
    try{shareOrigin();const result=await service.manage(req.user.id,req.validated.params.attemptId,'CREATE');
      const data={share:presentShare(result.share),created:result.created};
      return result.created?Response.created(res,data,'Score share created successfully.'):Response.success(res,data,'Score share already available.');
    }catch(error){next(error);}
  });
  router.delete('/attempts/:attemptId/share',authenticate,privacy,validate(ownedSchema),async(req,res,next)=>{
    try{return Response.success(res,await service.manage(req.user.id,req.validated.params.attemptId,'REVOKE'),'Score share revoked.');}
    catch(error){next(error);}
  });
  for(const [path,card]of [['/score-shares/:token',false],['/score-shares/:token/card.png',true]])router.get(path,privacy,publicLimit,validate(publicSchema),async(req,res,next)=>{
    try{const share=await service.publicShare(req.validated.params.token);
      if(card){res.type('png');res.set('Content-Disposition','inline; filename="artictern-local-lingo-score.png"');return res.send(await render(share));}
      res.set('Content-Security-Policy',"default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
      return res.type('html').send(shareHTML(share));
    }catch(error){next(error);}
  });
  return router;
}
export default createScoreShareRouter();
