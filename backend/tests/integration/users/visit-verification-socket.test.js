import {jest} from '@jest/globals';
import {createServer} from 'node:http';
import {io as connect} from 'socket.io-client';

jest.unstable_mockModule('@socket.io/redis-streams-adapter',()=>({createAdapter:()=>undefined}));
jest.unstable_mockModule('../../../src/config/redis.js',()=>({default:{}}));
jest.unstable_mockModule('../../../src/core/logger/logger.js',()=>({default:{info:jest.fn(),error:jest.fn()}}));
jest.unstable_mockModule('../../../src/modules/auth/services/index.js',()=>({AuthContextService:{
  authenticate:jest.fn(async token=>{
    if(!['owner','other'].includes(token)){throw Error('Invalid session');}
    return {user:{id:token},session:{id:`session-${token}`}};
  }),
}}));
jest.unstable_mockModule('../../../src/modules/posts/services/post-access.service.js',()=>({default:{}}));
jest.unstable_mockModule('../../../src/modules/chat/chat-typing.js',()=>({registerChatTyping:jest.fn()}));
jest.unstable_mockModule('../../../src/modules/moderation/dashboard/effects.js',()=>({disconnectRestrictedSockets:jest.fn()}));
const {initializeRealtimeServer,emitUserEvent}=await import('../../../src/realtime/realtime-server.js');

describe('visit verification private Socket.IO delivery',()=>{
  let server,sockets,url;
  const clients=[];
  async function client(token){
    const socket=connect(url,{auth:{token},transports:['websocket'],reconnection:false,forceNew:true});
    clients.push(socket);
    await new Promise((resolve,reject)=>{socket.once('connect',resolve);socket.once('connect_error',reject);});
    return socket;
  }
  beforeAll(async()=>{
    server=createServer();sockets=initializeRealtimeServer(server);
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    url=`http://127.0.0.1:${server.address().port}`;
  });
  afterEach(()=>{for(const socket of clients.splice(0)){socket.disconnect();}});
  afterAll(async()=>{await new Promise(resolve=>sockets.close(resolve));});
  test('owner sessions receive the event; another authenticated user does not',async()=>{
    const first=await client('owner'),second=await client('owner'),other=await client('other');
    const outsider=jest.fn();other.on('visit.verification.updated',outsider);
    const payload={eventId:'42',targetType:'PLACE',verificationId:'owned-id',status:'VERIFIED'};
    const received=Promise.all([first,second].map(socket=>new Promise(resolve=>socket.once('visit.verification.updated',resolve))));
    emitUserEvent('owner','visit.verification.updated',payload);
    expect(await received).toEqual([payload,payload]);
    await new Promise(resolve=>setTimeout(resolve,40));expect(outsider).not.toHaveBeenCalled();
  });
  test('missing and invalid sessions cannot subscribe',async()=>{
    await expect(client(undefined)).rejects.toThrow('Authentication required.');
    await expect(client('invalid')).rejects.toThrow('Authentication failed.');
  });
});
