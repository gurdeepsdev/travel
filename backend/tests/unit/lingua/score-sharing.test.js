import {jest} from '@jest/globals';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import express from 'express';
import request from 'supertest';
import {rateLimit} from 'express-rate-limit';
import yaml from 'js-yaml';
import SwaggerParser from '@apidevtools/swagger-parser';
import sharp from 'sharp';
import {cardSVG,presentShare,shareHTML,shareOrigin,renderCard} from '../../../src/modules/lingua/sharing/score-share.presentation.js';
import {createScoreShareRouter} from '../../../src/modules/lingua/sharing/score-share.routes.js';
import {createConversationSchema,sendMessageSchema} from '../../../src/modules/chat/chat.validation.js';
const share={token:'a'.repeat(43),languageName:'French',lessonTitle:'At the café',score:{correctCount:2,questionCount:3,percentage:66.67},expiresAt:'2027-01-21T00:00:00.000Z'};
const saved={...process.env};
afterEach(()=>{process.env={...saved};});
test('standalone score sharing OpenAPI is valid and identical in source/served app Swagger without touching support',async()=>{
  const doc=yaml.load(readFileSync(new URL('../../../lingua-score-sharing.openapi.yaml',import.meta.url),'utf8'));
  await SwaggerParser.validate(structuredClone(doc));
  for(const file of ['today-apis.yaml','today-apis.bundle.yaml']){
    const spec=yaml.load(readFileSync(new URL('../../../'+file,import.meta.url),'utf8'));
    for(const [path,operations]of Object.entries(doc.paths))expect(spec.paths[path]).toEqual(operations);
    for(const [name,schema]of Object.entries(doc.components.schemas))expect(spec.components.schemas[name]).toEqual(schema);
    for(const operation of Object.values(doc.paths).flatMap(item=>Object.values(item)))expect(Object.values(spec.paths).flatMap(item=>Object.values(item)).filter(value=>value?.operationId===operation.operationId)).toHaveLength(1);
    expect(spec.paths['/support/tickets']).toBeDefined();
  }
  expect(doc.paths['/lingua/score-shares/{token}'].get.security).toEqual([]);
  expect(doc.paths['/lingua/attempts/{attemptId}/share'].post.security).toEqual([{bearerAuth:[]}]);
});
test.each(['direct','group','community'])('generated share text uses unchanged %s conversation and normal TEXT message contracts',type=>{
  process.env.LINGUA_SCORE_SHARE_ORIGIN='https://apitest.artictern.com';const rendered=presentShare(share),conversationId=randomUUID();
  const targetKey=type==='direct'?'userId':type==='group'?'groupId':'communityId';
  expect(createConversationSchema.safeParse({params:{},query:{},body:{type,[targetKey]:randomUUID()}}).success).toBe(true);
  const payload=sendMessageSchema.parse({params:{conversationId},query:{},body:{text:rendered.text,clientMessageId:randomUUID()}});
  expect(payload.body.text).toContain(rendered.url);expect(payload.body.text.length).toBeLessThanOrEqual(4096);expect(payload.body.itineraryId).toBeUndefined();expect(payload.body.assetIds).toBeUndefined();
});
test('share URLs only use validated configuration; production rejects HTTP, credentials and path/query/fragment origins',()=>{
  process.env.NODE_ENV='production';
  for(const value of ['http://localhost:5000','http://unsafe.test','https://user:pass@safe.test','https://safe.test/path','https://safe.test/?q=1','https://safe.test/#fragment','not-url']){
    process.env.LINGUA_SCORE_SHARE_ORIGIN=value;expect(()=>shareOrigin()).toThrow();
  }
  process.env.LINGUA_SCORE_SHARE_ORIGIN='https://api.example.test';expect(presentShare(share).url).toMatch(/^https:\/\/api.example.test\/api\/v1\/lingua\/score-shares\//);
  process.env.NODE_ENV='test';process.env.LINGUA_SCORE_SHARE_ORIGIN='http://localhost:5000';expect(shareOrigin()).toBe('http://localhost:5000');
});
test('HTML and SVG escape labels instead of interpreting tags, links, entities or XML',()=>{
  process.env.LINGUA_SCORE_SHARE_ORIGIN='https://apitest.artictern.com';
  const input={...share,languageName:'<script>&"test',lessonTitle:'<image href="https://evil.test"/> & café'};
  const html=shareHTML(input),svg=cardSVG(input);expect(html).not.toContain('<script>');expect(html).toContain('&lt;script&gt;');expect(svg).not.toContain('<image');expect(svg).toContain('&lt;image');
  expect(svg).not.toContain('<foreignObject');expect(svg).not.toContain('xlink:href');expect(html).toContain('noindex,nofollow,noarchive');
});
test.each([0,66.67,100])('PNG renderer produces correctly sized raster for %s percent',async percentage=>{
  const buffer=await renderCard({...share,score:{correctCount:percentage===100?3:percentage===0?0:2,questionCount:3,percentage}});
  expect(buffer.subarray(0,8).toString('hex')).toBe('89504e470d0a1a0a');expect(await sharp(buffer).metadata()).toMatchObject({format:'png',width:1200,height:630});
});
test('public preview/card limit is shared, does not require auth, and blocks excess work before database/render',async()=>{
  const service={publicShare:jest.fn(async()=>share)},render=jest.fn(async()=>Buffer.from('image'));
  const app=express();app.use('/api/v1/lingua',createScoreShareRouter({service,render,authenticate:(_req,res)=>res.sendStatus(401),
    limiter:rateLimit({windowMs:60000,limit:2,standardHeaders:false,legacyHeaders:false})}));
  process.env.LINGUA_SCORE_SHARE_ORIGIN='https://apitest.artictern.com';
  const path='/api/v1/lingua/score-shares/'+share.token;
  expect((await request(app).get(path)).status).toBe(200);expect((await request(app).get(path+'/card.png')).status).toBe(200);
  expect((await request(app).get(path)).status).toBe(429);expect(service.publicShare).toHaveBeenCalledTimes(2);expect(render).toHaveBeenCalledTimes(1);
});
test('adding score routes does not intercept existing lesson/result/finish routes or authenticate unrelated endpoints',async()=>{
  const authenticate=jest.fn((_req,res)=>res.sendStatus(401)),app=express();app.use('/lingua',createScoreShareRouter({service:{},authenticate}));
  app.get('/lingua/attempts/:attemptId/result',(_req,res)=>res.json({unchanged:true}));
  expect((await request(app).get('/lingua/attempts/'+randomUUID()+'/result')).body).toEqual({unchanged:true});expect(authenticate).not.toHaveBeenCalled();
});
