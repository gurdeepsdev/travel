import {jest} from '@jest/globals';
import express from 'express';
import request from 'supertest';
const set=jest.fn();
jest.unstable_mockModule('../../../src/modules/chat/chat-notifications.service.js',()=>({setNotificationPresence:set}));
const {registerNotificationPresenceRoutes}=await import('../../../src/modules/chat/chat-notification-presence.routes.js');
const id='11111111-1111-4111-8111-111111111111';
const app=express();app.use(express.json());
app.use((req,res,next)=>{if(req.get('Authorization')!=='Bearer test'){return res.sendStatus(401);}req.user={id:'user'};req.session={id:'session'};next();});
registerNotificationPresenceRoutes(app);
app.use((error,_req,res,next)=>{void next;res.status(error.statusCode??500).json({code:error.code});});
const api=(path=`/conversations/${id}/presence`)=>request(app).put(path).set('Authorization','Bearer test');
beforeEach(()=>{set.mockReset();set.mockResolvedValue({active:true,expiresInSeconds:45});});
test('requires authentication and does not accept caller user/session selection',async()=>{
  expect((await request(app).put(`/conversations/${id}/presence`).send({active:true})).status).toBe(401);
  for(const extra of [{userId:id},{sessionId:id}])expect((await api().send({active:true,...extra})).status).toBe(400);
  expect(set).not.toHaveBeenCalled();
});
test.each([{}, {active:'true'}, {active:1}, {active:null}])('rejects invalid body %j',async body=>{
  expect((await api().send(body)).status).toBe(400);expect(set).not.toHaveBeenCalled();
});
test('rejects invalid IDs and unknown query parameters',async()=>{
  expect((await api('/conversations/bad/presence').send({active:true})).status).toBe(400);
  expect((await api(`/conversations/${id}/presence?userId=${id}`).send({active:true})).status).toBe(400);
});
test.each([true,false])('binds active=%s to current authenticated session',async active=>{
  set.mockResolvedValue({active,expiresInSeconds:active?45:0});
  const response=await api().send({active});expect(response.status).toBe(200);
  expect(set).toHaveBeenCalledWith('user','session',id,active);
  expect(response.body.data).toEqual({active,expiresInSeconds:active?45:0});
});
test('propagates inaccessible conversation without changing authorization',async()=>{
  set.mockRejectedValue({statusCode:404,code:'CHAT.CONVERSATION_NOT_FOUND'});
  expect((await api().send({active:true})).status).toBe(404);
});
