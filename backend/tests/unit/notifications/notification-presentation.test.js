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
test('batch lookup is preserved and other notification bodies stay unchanged',async()=>{
  const client={query:jest.fn().mockResolvedValue({rows:[{user_id:'actor',display_name:'Sparsh'}]})};
  const results=await hydrateNotifications(client,[row,{...row,type:'POST_COMMENT_RECEIVED',body:'Existing comment text'}]);
  expect(client.query).toHaveBeenCalledTimes(1);
  expect(results[0].body).toBe('Sparsh reacted to your post.');
  expect(results[1].body).toBe('Existing comment text');
  expect(row.body).toBe('Someone reacted to your post.');
});
