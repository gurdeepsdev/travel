import * as V from '../../../src/modules/community/community.validation.js';
import {readFileSync} from 'node:fs';
import yaml from 'js-yaml';
const id='11111111-1111-4111-8111-111111111111';
const input=body=>({params:{},query:{},body});
test('community creation supports both join modes and requires an image',()=>{
  for(const joinType of ['OPEN','APPROVAL']) expect(V.creation.safeParse(input({name:'Delhi',iconAssetId:id,joinType})).success).toBe(true);
  for(const body of [{name:'Delhi'}, {name:'',iconAssetId:id}, {name:'Delhi',iconAssetId:id,ownerId:id}, {name:'Delhi',iconAssetId:id,joinType:'private'}])
    expect(V.creation.safeParse(input(body)).success).toBe(false);
});
test('partial update does not reset an existing join mode',()=>{
  expect(V.editing.parse({params:{communityId:id},query:{},body:{name:'Updated'}}).body).toEqual({name:'Updated'});
  expect(V.editing.safeParse({params:{communityId:id},query:{},body:{}}).success).toBe(false);
});
test('app Swagger keeps image required for both create flows and optional for metadata updates',()=>{
  for(const file of ['today-apis.yaml','today-apis.bundle.yaml']){
    const doc=yaml.load(readFileSync(new URL('../../../'+file,import.meta.url),'utf8'));
    const create=doc.paths['/communities'].post;
    expect(create.requestBody.content['multipart/form-data'].schema.required).toContain('image');
    expect(create.requestBody.content['application/json'].schema.required).toContain('iconAssetId');
    expect(create.description).toContain('Image is mandatory on creation');
    const edit=doc.paths['/communities/{communityId}'].patch;
    expect(edit.requestBody.content['multipart/form-data'].schema.required??[]).not.toContain('image');
  }
});
test('role and join review accept only supported changes',()=>{
  for(const role of ['ADMIN','MEMBER']) expect(V.role.safeParse({params:{communityId:id,userId:id},query:{},body:{role}}).success).toBe(true);
  expect(V.role.safeParse({params:{communityId:id,userId:id},query:{},body:{role:'OWNER'}}).success).toBe(false);
  expect(V.review.safeParse({params:{communityId:id,requestId:id},query:{},body:{status:'ACCEPTED'}}).success).toBe(true);
});
test('pagination bounds and UUIDs are validated',()=>{
  expect(V.listing.safeParse(input(undefined)).success).toBe(true);
  expect(V.listing.safeParse({params:{},query:{limit:1000}}).success).toBe(false);
  expect(V.resource.safeParse({params:{communityId:'invalid'},query:{}}).success).toBe(false);
});
test('invitation inputs accept only recipient UUID and explicit decisions',()=>{
  const base={params:{communityId:id},query:{}};
  expect(V.invite.safeParse({...base,body:{userId:id}}).success).toBe(true);
  for(const body of [{},{userId:'invalid'},{userId:id,role:'ADMIN'}])expect(V.invite.safeParse({...base,body}).success).toBe(false);
  for(const status of ['ACCEPTED','DECLINED'])expect(V.invitationDecision.safeParse({...base,params:{communityId:id,invitationId:id},body:{status}}).success).toBe(true);
  expect(V.invitationDecision.safeParse({...base,params:{communityId:id,invitationId:id},body:{status:'CANCELLED'}}).success).toBe(false);
  expect(V.myInvitations.parse({params:{},query:{}}).query).toEqual({status:'PENDING',limit:20});
});
