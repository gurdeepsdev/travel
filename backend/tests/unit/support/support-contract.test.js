import {readFileSync} from 'node:fs';
import yaml from 'js-yaml';
import SwaggerParser from '@apidevtools/swagger-parser';
import {createSchema,replySchema,listSchema,detailSchema,categories,statuses} from '../../../src/modules/support/support.validation.js';
const uuid='267f2851-23be-4e1e-b56e-c0fd390b18d6';
const doc=yaml.load(readFileSync(new URL('../../../support.openapi.yaml',import.meta.url),'utf8'));
test('standalone support OpenAPI validates and both app Swagger contracts include identical support paths/schemas',async()=>{
  await SwaggerParser.validate(structuredClone(doc));
  for(const file of ['today-apis.yaml','today-apis.bundle.yaml']){
    const spec=yaml.load(readFileSync(new URL('../../../'+file,import.meta.url),'utf8'));
    for(const [path,item]of Object.entries(doc.paths))expect(spec.paths[path]).toEqual(item);
    for(const [name,schema]of Object.entries(doc.components.schemas))expect(spec.components.schemas[name]).toEqual(schema);
    expect(spec.tags.some(tag=>tag.name==='Support Tickets')).toBe(true);
    for(const operation of Object.values(doc.paths).flatMap(item=>Object.values(item)))expect(Object.values(spec.paths).flatMap(item=>Object.values(item)).filter(value=>value?.operationId===operation.operationId)).toHaveLength(1);
  }
});
test('support Swagger matches runtime category/status/limits/defaults and enforces app bearer authentication only',()=>{
  expect(doc.components.schemas.SupportTicketCreateInput.properties.category.enum).toEqual(categories);
  expect(doc.components.schemas.SupportTicket.properties.status.enum).toEqual(statuses);
  for(const item of Object.values(doc.paths))for(const operation of Object.values(item)){
    expect(operation.security).toEqual([{bearerAuth:[]}]);expect(operation.tags).toEqual(['Support Tickets']);
  }
  expect(createSchema.parse({params:{},query:{},body:{subject:' subject ',message:' text ',clientRequestId:uuid}}).body).toEqual({subject:'subject',message:'text',category:'GENERAL',clientRequestId:uuid});
  expect(listSchema.parse({params:{},query:{}}).query).toEqual({status:'ALL',limit:20});
  expect(detailSchema.parse({params:{ticketId:uuid},query:{}}).query).toEqual({limit:20});
});
test.each([{}, {message:' ',clientRequestId:uuid},{message:'x'.repeat(4001),clientRequestId:uuid},{message:'a\0b',clientRequestId:uuid},
  {message:'text',clientRequestId:uuid,senderType:'STAFF'},{message:'text',clientRequestId:uuid,isInternal:true}])('rejects invalid reply input %#',body=>{
  expect(replySchema.safeParse({params:{ticketId:uuid},query:{},body}).success).toBe(false);
});
test('maximum text lengths and multiline Unicode replies are accepted without HTML interpretation or truncation',()=>{
  expect(createSchema.safeParse({params:{},query:{},body:{subject:'x'.repeat(150),message:'x'.repeat(4000),clientRequestId:uuid}}).success).toBe(true);
  expect(replySchema.parse({params:{ticketId:uuid},query:{},body:{message:' नमस्ते\nHelp needed ',clientRequestId:uuid}}).body.message).toBe('नमस्ते\nHelp needed');
});
