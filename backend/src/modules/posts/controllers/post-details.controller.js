import Response from '../../../core/response/index.js';
import service from '../services/post-details.service.js';

export default {
  async get(req,res,next) {
    try {
      return Response.success(res,await service.get({postId:req.validated.params.postId,userId:req.user.id}),'Post fetched successfully.');
    } catch(error){return next(error);}
  },
};
