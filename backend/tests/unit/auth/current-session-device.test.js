import {jest} from '@jest/globals';
import express from 'express';
import request from 'supertest';
const updateCurrentDevice=jest.fn();
jest.unstable_mockModule('../../../src/modules/auth/repositories/sessions.repository.js',()=>({default:{updateCurrentDevice}}));
jest.unstable_mockModule('../../../src/middleware/auth.middleware.js',()=>({default:{authenticate:(req,res,next)=>{
  if(req.headers.authorization!=='Bearer test')return res.status(401).json({success:false});
  req.user={id:'owner'};req.session={id:'current'};next();
}}}));
const {default:router}=await import('../../../src/modules/auth/current-session-device.routes.js');
const {default:errors}=await import('../../../src/middleware/error.middleware.js');
const app=express();app.use(express.json());app.use('/api/v1/auth',router);app.use(errors);
const row={id:'current',user_id:'owner',device_name:'Old',device_type:'ios',refresh_token_hash:'secret',expires_at:'2027-01-01',created_at:'2026-12-01',ip_address:'ip',user_agent:'agent'};
const patch=(body,path='')=>request(app).patch('/api/v1/auth/sessions/current/device'+path).set('Authorization','Bearer test').send(body);
beforeEach(()=>{jest.clearAllMocks();updateCurrentDevice.mockImplementation(async value=>({...row,device_name:value.deviceName??row.device_name,device_type:value.deviceType??row.device_type}));});
test('requires authentication',async()=>{
  expect((await request(app).patch('/api/v1/auth/sessions/current/device').send({deviceName:'Phone'})).status).toBe(401);
  expect(updateCurrentDevice).not.toHaveBeenCalled();
});
test('updates authenticated current session, trims values and returns existing session format without tokens',async()=>{
  const response=await patch({deviceName:' Pixel 9 ',deviceType:' android '});
  expect(response.status).toBe(200);
  expect(updateCurrentDevice).toHaveBeenCalledWith({userId:'owner',sessionId:'current',deviceName:'Pixel 9',deviceType:'android'});
  expect(response.body.data.session).toEqual({id:'current',current:true,deviceName:'Pixel 9',deviceType:'android',ipAddress:'ip',userAgent:'agent',createdAt:row.created_at,expiresAt:row.expires_at});
  expect(JSON.stringify(response.body)).not.toContain('secret');expect(response.headers['set-cookie']).toBeUndefined();
});
test.each([{deviceName:'Phone'},{deviceType:'android'}])('partial update preserves omitted field %j',async body=>{
  const response=await patch(body);expect(response.status).toBe(200);
  expect(response.body.data.session.deviceName).toBe(body.deviceName??'Old');
  expect(response.body.data.session.deviceType).toBe(body.deviceType??'ios');
});
test.each([{}, {deviceName:null},{deviceType:1},{deviceName:''},{deviceName:'   '},{deviceName:'a'.repeat(51)},{deviceType:'a'.repeat(101)},{deviceName:'a\nb'},
  {deviceName:'Phone',sessionId:'other'},{deviceType:'ios',userId:'other'},{refreshToken:'token'}])('rejects invalid fields %j',async body=>{
  expect((await patch(body)).status).toBe(400);expect(updateCurrentDevice).not.toHaveBeenCalled();
});
test('rejects query-based session selection',async()=>{
  expect((await patch({deviceName:'Phone'},'?sessionId=other')).status).toBe(400);expect(updateCurrentDevice).not.toHaveBeenCalled();
});
test('accepts maximum label lengths and rejects trailing control characters',async()=>{
  expect((await patch({deviceName:'a'.repeat(50),deviceType:'a'.repeat(100)})).status).toBe(200);
  updateCurrentDevice.mockClear();
  expect((await patch({deviceName:'Phone\n'})).status).toBe(400);
  expect(updateCurrentDevice).not.toHaveBeenCalled();
});
test('session removed or expired between authentication and update is not recreated',async()=>{
  updateCurrentDevice.mockResolvedValue(null);expect((await patch({deviceName:'Phone'})).status).toBe(401);
});
test('database failures remain sanitized',async()=>{
  updateCurrentDevice.mockRejectedValue(Error('private database details'));
  const response=await patch({deviceName:'Phone'});expect(response.status).toBe(500);expect(JSON.stringify(response.body)).not.toContain('private database');
});
