import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {createRelay} from './server.js';
import {createFcmSender} from '../../backend/src/modules/notifications/notification-fcm.service.js';
import {notificationTypes} from '../../backend/src/modules/notifications/notification.types.js';

const secret='local-test-only-'.repeat(5);
const itineraryId='11111111-1111-4111-8111-111111111111';
const settlementId='22222222-2222-4222-8222-222222222222';
const notificationId='33333333-3333-4333-8333-333333333333';
const dashboard=`https://artictern.com/itinerary/${itineraryId}/expenses`;
const navigation={navigationScreen:'EXPENSE_DASHBOARD',itineraryId,deepLink:dashboard};
const input={token:'local-test-device-token-not-real',notificationId,type:'SHARED_EXPENSE_ADDED',
  target:{type:'ITINERARY',id:itineraryId},data:navigation};

async function fixture(t){
  const sent=[];let authCalls=0;
  const server=createRelay({secret,project:'local-test-project',
    auth:{getAccessToken:async()=>{authCalls++;return 'local-test-oauth';}},
    http:async(url,options)=>{sent.push({url,message:JSON.parse(options.body).message});return new Response('{}',{status:200});}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  const url=`http://127.0.0.1:${server.address().port}/send`;
  return {sent,url,authCalls:()=>authCalls,send:async(value=input)=>{
    const body=JSON.stringify(value),timestamp=String(Date.now());
    const signature=createHmac('sha256',secret).update(`${timestamp}\nPOST\n/send\n${body}`).digest('hex');
    return fetch(url,{method:'POST',headers:{'X-Relay-Timestamp':timestamp,'X-Relay-Signature':signature},body});
  }};
}

test('expense dashboard navigation reaches FCM unchanged',async t=>{
  const f=await fixture(t);
  assert.equal((await f.send()).status,200);
  assert.deepEqual(f.sent[0].message.data,{...navigation,notificationId,type:input.type,targetType:'ITINERARY',targetId:itineraryId});
  assert.equal(f.authCalls(),1);
  assert.equal(f.sent[0].message.android.notification.tag,notificationId);
  assert.equal(f.sent[0].message.apns.headers['apns-collapse-id'],notificationId);
});

test('optional settlement context supports all four lifecycle outcomes',async t=>{
  const f=await fixture(t);
  for(const status of ['CREATED','CONFIRMED','REJECTED','CANCELLED']){
    const type=`EXPENSE_SETTLEMENT_${status}`;
    const data={...navigation,settlementId,deepLink:`${dashboard}?settlementId=${settlementId}`};
    assert.equal((await f.send({...input,type,data})).status,200);
    assert.deepEqual(f.sent.at(-1).message.data,{...data,notificationId,type,targetType:'ITINERARY',targetId:itineraryId});
  }
  assert.equal(f.sent.length,4);
});

test('dashboard link may omit settlement query while typed settlement metadata remains valid',async t=>{
  const f=await fixture(t);
  assert.equal((await f.send({...input,data:{...navigation,settlementId}})).status,200);
  assert.equal(f.sent[0].message.data.settlementId,settlementId);
  assert.equal(f.sent[0].message.data.deepLink,dashboard);
});

test('uppercase UUIDs retain the exact typed navigation values',async t=>{
  const f=await fixture(t);
  const id='AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE';
  const data={navigationScreen:'EXPENSE_DASHBOARD',itineraryId:id,settlementId:id,
    deepLink:`https://artictern.com/itinerary/${id}/expenses?settlementId=${id}`};
  assert.equal((await f.send({...input,target:{type:'ITINERARY',id},data})).status,200);
  assert.equal(f.sent[0].message.data.deepLink,data.deepLink);
});

test('unsafe, malformed and inconsistent expense navigation fails before OAuth or FCM',async t=>{
  const f=await fixture(t);
  const cases=[
    {...navigation,settlementId:'not-a-uuid'},
    {...navigation,settlementId:123},
    {...navigation,settlementId:{id:settlementId}},
    {...navigation,settlementId:''},
    {...navigation,settlementId:null},
    {...navigation,deepLink:`${dashboard}?settlementId=${settlementId}`},
    {...navigation,itineraryId:settlementId},
    {...navigation,itineraryId:undefined},
    {...navigation,navigationScreen:'ITINERARY'},
    {...navigation,navigationScreen:undefined},
    {...navigation,deepLink:`${dashboard}?settlementId=invalid`,settlementId},
    {...navigation,deepLink:`${dashboard}?settlementId=${notificationId}`,settlementId},
    {...navigation,deepLink:`${dashboard}?other=${settlementId}`},
    {...navigation,deepLink:`${dashboard}?settlementId=${settlementId}&other=x`,settlementId},
    {...navigation,deepLink:`${dashboard}?settlementId=${settlementId}&settlementId=${settlementId}`,settlementId},
    {...navigation,deepLink:`${dashboard}?settlementId=`},
    {...navigation,deepLink:`${dashboard}?`},
    {...navigation,deepLink:`${dashboard}#fragment`},
    {...navigation,deepLink:`${dashboard}\n`},
    {...navigation,deepLink:`${dashboard}\r`},
    {...navigation,deepLink:`${dashboard}/`},
    {...navigation,deepLink:`${dashboard}/nested`},
    {...navigation,deepLink:`${dashboard.replace('/expenses','/other/../expenses')}`},
    {...navigation,deepLink:`${dashboard}?settlement%49d=${settlementId}`,settlementId},
    {...navigation,deepLink:dashboard.replace('https:','http:')},
    {...navigation,deepLink:dashboard.replace('artictern.com','evil.example')},
    {...navigation,deepLink:dashboard.replace('artictern.com','artictern.com.evil.example')},
    {...navigation,deepLink:dashboard.replace('https://','https://user:pass@')},
    {...navigation,deepLink:dashboard.replace(itineraryId,'-'.repeat(36))},
    {...navigation,deepLink:`${dashboard}?settlementId=${'-'.repeat(36)}`,settlementId:'-'.repeat(36)},
    {...navigation,deepLink:`https://artictern.com/post/${itineraryId}?settlementId=${settlementId}`,settlementId},
    {...navigation,deepLink:`https://artictern.com/itinerary/${itineraryId}?settlementId=${settlementId}`,settlementId},
    {...navigation,unexpectedKey:'not-allowed'},
  ];
  for(const data of cases){
    assert.equal((await f.send({...input,data})).status,400,JSON.stringify(data));
  }
  assert.equal(f.authCalls(),0);assert.equal(f.sent.length,0);
});

test('legacy navigation paths and omitted navigation remain supported',async t=>{
  const f=await fixture(t);
  for(const path of ['u','post','itinerary','community','group','chat']){
    const data={deepLink:`https://artictern.com/${path}/${itineraryId}`};
    assert.equal((await f.send({...input,data})).status,200);
    assert.equal(f.sent.at(-1).message.data.deepLink,data.deepLink);
  }
  assert.equal((await f.send({...input,data:undefined})).status,200);
  assert.equal(f.sent.length,7);
});

test('typed settlement metadata can be forwarded without any deep link',async t=>{
  const f=await fixture(t);
  assert.equal((await f.send({...input,data:{navigationScreen:'EXPENSE_DASHBOARD',itineraryId,settlementId}})).status,200);
  assert.equal(f.sent[0].message.data.settlementId,settlementId);
  assert.equal(f.sent[0].message.data.deepLink,undefined);
});

test('new metadata retains existing per-value and aggregate size limits',async t=>{
  const f=await fixture(t);
  const cases=[{...navigation,actorDisplayName:'x'.repeat(513)},
    {...navigation,actorDisplayName:'अ'.repeat(250),actorUsername:'अ'.repeat(250),username:'अ'.repeat(250)}];
  assert(Buffer.byteLength(JSON.stringify(cases[1]))>2000);
  for(const data of cases)assert.equal((await f.send({...input,data})).status,400);
  assert.equal(f.authCalls(),0);assert.equal(f.sent.length,0);
});

test('real backend expense sender interoperates with signed relay over local HTTP for every expense type',async t=>{
  const f=await fixture(t);
  const keys=['NOTIFICATION_RELAY_URL','NOTIFICATION_RELAY_SECRET','NOTIFICATION_FCM_CREDENTIALS_FILE'];
  const previous=Object.fromEntries(keys.map(key=>[key,process.env[key]]));
  t.after(()=>{for(const key of keys)if(previous[key]===undefined)delete process.env[key];else process.env[key]=previous[key];});
  process.env.NOTIFICATION_RELAY_URL='https://relay.example/send';process.env.NOTIFICATION_RELAY_SECRET=secret;
  delete process.env.NOTIFICATION_FCM_CREDENTIALS_FILE;
  const sender=createFcmSender({Auth:function(){throw Error('Backend must not load FCM credentials');},http:{post:async(url,body,config)=>{
    assert.equal(url,'https://relay.example/send');
    const response=await fetch(f.url,{method:'POST',headers:config.headers,body});
    assert.equal(response.status,200,body);
  }}});
  const types=Object.entries(notificationTypes).filter(([,rule])=>rule.category==='EXPENSES').map(([type])=>type);
  for(const type of types){
    await sender({token:input.token,notification_id:notificationId,type,target:input.target,
      event_key:`expense:${type}:${settlementId}`,actor:{username:'uat-tester',displayName:'Test User'}});
    const message=f.sent.at(-1).message;
    assert.equal(message.data.navigationScreen,'EXPENSE_DASHBOARD');
    assert.equal(message.data.itineraryId,itineraryId);
    assert.equal(message.data.settlementId,type.startsWith('EXPENSE_SETTLEMENT_')?settlementId:undefined);
    assert.equal(message.data.deepLink,type.startsWith('EXPENSE_SETTLEMENT_')?`${dashboard}?settlementId=${settlementId}`:dashboard);
  }
  assert.equal(f.sent.length,types.length);
});
