import Posts from '../../users/repositories/posts.repository.js';
import PostAccess from './post-access.service.js';

export default {
  async get({postId,userId}) {
    const [post]=await Posts.getPostsByIds({postIds:[postId],viewerUserId:userId});
    if(!post)throw PostAccess.createNotFoundError();
    return {post};
  },
};
