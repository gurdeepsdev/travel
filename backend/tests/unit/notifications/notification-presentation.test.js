import {jest} from '@jest/globals';
import {hydrateNotifications} from '../../../src/modules/notifications/notification-presentation.js';

const row={user_id:'owner',actor_id:'actor',type:'POST_REACTION_RECEIVED',body:'Someone reacted to your post.',target:{type:'POST',id:'post'}};
const hydrate=async profiles=>{
  const client={query:jest.fn().mockResolvedValue({rows:profiles})};
  const [result]=await hydrateNotifications(client,[row]);
  return {result,client};
};
test.each([
  [' Sparsh Tandon ','sparsh','Sparsh Tandon'],
  ['   ','guri','guri'],
  [null,'guri','guri'],
  [null,null,'Someone'],
])('reaction body uses safe actor name %j / %j',async(display_name,username,name)=>{
  const {result}=await hydrate([{user_id:'actor',display_name,username}]);
  expect(result.body).toBe(`${name} reacted to your post.`);
  expect(result.actor.userId).toBe('actor');
  expect(result.target).toEqual(row.target);
});
test('missing or privacy-filtered actor does not leak stored names',async()=>{
  const client={query:jest.fn().mockResolvedValue({rows:[]})};
  const [result]=await hydrateNotifications(client,[{...row,body:'Hidden name reacted to your post.'}]);
  expect(result.body).toBe('Someone reacted to your post.');
  expect(result.actor).toBeNull();
});
test('batch lookup distinguishes comment from reaction and preserves unrelated notification copy',async()=>{
  const client={query:jest.fn().mockResolvedValue({rows:[{user_id:'actor',display_name:'Sparsh'}]})};
  const results=await hydrateNotifications(client,[row,{...row,type:'POST_COMMENT_RECEIVED',body:'Incorrect reacted text'},{...row,type:'TRIP_COMPLETED',body:'Existing trip text'}]);
  expect(client.query).toHaveBeenCalledTimes(1);
  expect(results[0].body).toBe('Sparsh reacted to your post.');
  expect(results[1].body).toBe('Sparsh commented on your post.');
  expect(results[2].body).toBe('Existing trip text');
  expect(row.body).toBe('Someone reacted to your post.');
});
test('comment and reply hydration batches target lookup and does not expose comment excerpts',async()=>{
  const client={query:jest.fn().mockResolvedValueOnce({rows:[{user_id:'actor',display_name:'Sparsh'}]})
    .mockResolvedValueOnce({rows:[{id:'comment',post_id:'post',parent_comment_id:'parent'}]})};
  const [comment,reply]=await hydrateNotifications(client,[{...row,type:'POST_COMMENT_RECEIVED',target:{type:'COMMENT',id:'comment'},body:'PRIVATE TEXT'},
    {...row,type:'COMMENT_REPLY_RECEIVED',target:{type:'COMMENT',id:'comment'},body:'Someone reacted'}]);
  expect(client.query).toHaveBeenCalledTimes(2);expect(comment.body).toBe('Sparsh commented on your post.');expect(reply.body).toBe('Sparsh replied to your comment.');
  expect(reply.navigation).toEqual({deepLink:'https://artictern.com/post/post',screen:'POST',params:{postId:'post',commentId:'comment',parentCommentId:'parent'}});
  expect(JSON.stringify([comment,reply])).not.toContain('PRIVATE TEXT');
});
