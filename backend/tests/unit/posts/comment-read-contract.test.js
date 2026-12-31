import {readFileSync} from 'node:fs';
import yaml from 'js-yaml';
import SwaggerParser from '@apidevtools/swagger-parser';
import {getCommentSchema} from '../../../src/modules/posts/validations/post-comments.validation.js';
const id='11111111-1111-4111-8111-111111111111';
test('targeted lookup accepts only comment UUID without caller-selected user or post',()=>{
  expect(getCommentSchema.parse({params:{commentId:id},query:{}}).params.commentId).toBe(id);
  for(const input of [
    {params:{commentId:'bad'},query:{}},
    {params:{commentId:id},query:{userId:id}},
    {params:{commentId:id},query:{postId:id}},
    {params:{commentId:id},query:{},body:{comment:'mutation'}},
  ])expect(getCommentSchema.safeParse(input).success).toBe(false);
});
test.each(['posts.openapi.yaml','today-apis.yaml','today-apis.bundle.yaml'])('%s documents authenticated targeted lookup and capability flag',async file=>{
  const path=new URL(`../../../${file}`,import.meta.url);
  const spec=yaml.load(readFileSync(path,'utf8'));
  const operation=spec.paths['/comments/{commentId}'].get;
  expect(operation.security).toEqual([{bearerAuth:[]}]);
  expect(operation.operationId).toBe('getCommentById');
  const comment=spec.components.schemas.TargetedCommentResponse.properties.data.properties.comment;
  expect(comment.required).toEqual(expect.arrayContaining(['id','postId','parentCommentId','canViewLikes']));
  expect(comment.properties.canViewLikes.type).toBe('boolean');
  // Consolidated specs have unrelated legacy references; validate this contract independently.
  const scoped={openapi:spec.openapi,info:spec.info,paths:{'/comments/{commentId}':{get:operation}},
    components:{securitySchemes:spec.components.securitySchemes,schemas:{TargetedCommentResponse:spec.components.schemas.TargetedCommentResponse}}};
  await expect(SwaggerParser.validate(scoped)).resolves.toHaveProperty('openapi','3.0.3');
  if(file==='posts.openapi.yaml')await expect(SwaggerParser.bundle(path.pathname)).resolves.toHaveProperty('openapi','3.0.3');
});
