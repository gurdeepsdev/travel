import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import {readFileSync} from 'node:fs';
import yaml from 'js-yaml';
const searchFeed=jest.fn(),searchChat=jest.fn();
jest.unstable_mockModule('../../../src/modules/search/search.service.js',()=>({searchFeed,searchChat}));
jest.unstable_mockModule('../../../src/middleware/auth.middleware.js',()=>({default:{authenticate:(req,res,next)=>{
  if(!req.headers.authorization)return res.status(401).json({success:false});
  req.user={id:'11111111-1111-4111-8111-111111111111'};next();
}}}));
const {default:router}=await import('../../../src/modules/search/search.routes.js');
const app=express();app.use('/api/v1',router);app.use((e,req,res,next)=>res.status(e.statusCode??500).json({code:e.code}));
beforeEach(()=>{jest.resetAllMocks();searchFeed.mockResolvedValue({q:'Agra',type:'posts',results:[],pagination:{hasMore:false,nextCursor:null}});searchChat.mockResolvedValue({q:'Agra',scope:'conversations',results:[],pagination:{hasMore:false,nextCursor:null}});});
test.each(['/explore/search','/chat/search'])('%s requires authentication',async path=>{
  await request(app).get('/api/v1'+path+'?q=Agra').expect(401);
  expect(searchFeed).not.toHaveBeenCalled();expect(searchChat).not.toHaveBeenCalled();
});
test.each([['/explore/search',searchFeed,{q:'Agra',type:'posts',limit:20}],['/chat/search',searchChat,{q:'Agra',scope:'conversations',archived:false,limit:20}]])('%s validates defaults and prevents shared caching',async(path,service,options)=>{
  const response=await request(app).get('/api/v1'+path+'?q=%20Agra%20').set('Authorization','Bearer test').expect(200);
  expect(service).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111',options);
  expect(response.body.success).toBe(true);expect(response.headers['cache-control']).toBe('private, no-store');
});
test.each(['','?q=a','?q=ab&limit=0','?q=ab&limit=51','?q=ab&limit=1.5','?q=ab&extra=x','?q=ab&cursor=','?q=a%00b','?q='+('a'.repeat(101))])('both APIs reject invalid query %s',async query=>{
  for(const path of ['/explore/search','/chat/search'])await request(app).get('/api/v1'+path+query).set('Authorization','Bearer test').expect(400);
  expect(searchFeed).not.toHaveBeenCalled();expect(searchChat).not.toHaveBeenCalled();
});
test('tab/scope/id/archived validation rejects unsupported combinations',async()=>{
  for(const q of ['?q=ab&type=all','?q=ab&type=comments'])await request(app).get('/api/v1/explore/search'+q).set('Authorization','Bearer test').expect(400);
  for(const q of ['?q=ab&scope=all','?q=ab&archived=yes','?q=ab&scope=messages&conversationId=invalid','?q=ab&conversationId=11111111-1111-4111-8111-111111111111'])await request(app).get('/api/v1/chat/search'+q).set('Authorization','Bearer test').expect(400);
});
test('errors propagate without returning fake success',async()=>{
  searchChat.mockRejectedValue({statusCode:404,code:'CHAT.CONVERSATION_NOT_FOUND'});
  await request(app).get('/api/v1/chat/search?q=ab').set('Authorization','Bearer test').expect(404);
});
test.each(['cities','places'])('%s search preserves Google city identifiers in the existing success envelope',async type=>{
  const city={id:'22222222-2222-4222-8222-222222222222',name:'Delhi',googleCityPlaceId:'ChIJ-search-delhi'};
  const results=type==='cities'?[city]:[{id:'33333333-3333-4333-8333-333333333333',name:'Red Fort',city}];
  const data={q:'delhi',type,results,pagination:{hasMore:false,nextCursor:null}};searchFeed.mockResolvedValue(data);
  const response=await request(app).get(`/api/v1/explore/search?q=delhi&type=${type}`).set('Authorization','Bearer test');
  expect(response.status).toBe(200);expect(response.body.data).toEqual(data);expect(response.headers['cache-control']).toBe('private, no-store');
});
test('source and served Swagger document nullable Google city identifiers at both search result paths',()=>{
  const docs=['today-apis.yaml','today-apis.bundle.yaml'].map(file=>yaml.load(readFileSync(new URL('../../../'+file,import.meta.url),'utf8')));
  for(const doc of docs){
    const city=doc.components.schemas.SearchCity,placeCity=doc.components.schemas.SearchPlace.properties.city;
    expect(city.required).toContain('googleCityPlaceId');expect(placeCity.required).toContain('googleCityPlaceId');
    expect(city.properties.googleCityPlaceId).toMatchObject({type:'string',nullable:true});expect(placeCity.properties.googleCityPlaceId).toMatchObject({type:'string',nullable:true});
    expect(city.properties.id).toEqual({type:'string',format:'uuid'});
  }
  expect(docs[0].components.schemas.SearchCity).toEqual(docs[1].components.schemas.SearchCity);
  expect(docs[0].components.schemas.SearchPlace).toEqual(docs[1].components.schemas.SearchPlace);
});
