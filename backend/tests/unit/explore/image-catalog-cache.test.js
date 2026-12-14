import {jest} from '@jest/globals';
import {createImageCatalogCache} from '../../../src/modules/explore/services/image-catalog-cache.js';

let clock,entries,redis,cache;
const value={places:[],pagination:{hasMore:false,nextCursor:null}},valid=v=>Array.isArray(v?.places);
beforeEach(()=>{
  clock=0;entries=new Map();
  const read=key=>{const e=entries.get(key);if(!e||e.until<=clock){entries.delete(key);return null;}return e.value;};
  redis={status:'ready',get:jest.fn(async key=>read(key)),set:jest.fn(async(key,v,_px,ms,_nx)=>{
    if(read(key)!==null)return null;entries.set(key,{value:v,until:clock+ms});return 'OK';
  }),eval:jest.fn(async(_script,count,...args)=>{
    if(_script.includes('PTTL'))return [await redis.get(args[0]),entries.get(args[0])?.until-clock||90000];
    if(read(args[0])!==args[count])return 0;
    if(count===2)entries.set(args[1],{value:args[3],until:clock+Number(args[4])*1000});
    entries.delete(args[0]);return 1;
  })};
  cache=createImageCatalogCache({redis,now:()=>clock,sleep:async ms=>{clock+=ms;}});
});
test('successful catalogs expire after 90 seconds and refresh',async()=>{
  const load=jest.fn(async()=>value);
  expect(await cache.getOrLoad('page',load,valid)).toEqual(value);await cache.getOrLoad('page',load,valid);
  expect(load).toHaveBeenCalledTimes(1);clock=90001;await cache.getOrLoad('page',load,valid);expect(load).toHaveBeenCalledTimes(2);
});
test('same-key requests coalesce while different keys load independently',async()=>{
  let resolve;const load=jest.fn(()=>new Promise(r=>{resolve=r;}));
  const first=cache.getOrLoad('one',load,valid),second=cache.getOrLoad('one',load,valid);
  await cache.getOrLoad('two',async()=>value,valid);
  while(!resolve)await Promise.resolve();resolve(value);
  expect(await first).toEqual(await second);expect(load).toHaveBeenCalledTimes(1);
});
test('separate process caches share Redis publication during a cold miss',async()=>{
  const second=createImageCatalogCache({redis,now:()=>clock,sleep:async ms=>{clock+=ms;}});
  const load=jest.fn(async()=>value);
  await Promise.all([cache.getOrLoad('page',load,valid),second.getOrLoad('page',load,valid)]);
  expect(load).toHaveBeenCalledTimes(1);
});
test.each(['broken JSON','null','{}'])('corrupt cache %s is a miss',async raw=>{
  entries.set('page',{value:raw,until:10000});const load=jest.fn(async()=>value);
  expect(await cache.getOrLoad('page',load,valid)).toEqual(value);expect(load).toHaveBeenCalledTimes(1);
});
test('rejected loads are not cached, release their lease and clear single-flight state',async()=>{
  const error=Error('upstream failed'),load=jest.fn().mockRejectedValueOnce(error).mockResolvedValue(value);
  await expect(cache.getOrLoad('page',load,valid)).rejects.toBe(error);
  expect(entries.has('page:lock')).toBe(false);await cache.getOrLoad('page',load,valid);expect(load).toHaveBeenCalledTimes(2);
});
test('invalid loader results are not cached',async()=>{
  await cache.getOrLoad('page',async()=>null,valid);expect(entries.has('page')).toBe(false);
});
test('stalled lease waiting is bounded and falls back without deleting someone else\'s lock',async()=>{
  entries.set('page:lock',{value:'other owner',until:8000});const load=jest.fn(async()=>value);
  expect(await cache.getOrLoad('page',load,valid)).toEqual(value);
  expect(clock).toBe(1200);expect(entries.get('page:lock').value).toBe('other owner');expect(entries.has('page')).toBe(false);
});
test('expired owners cannot publish stale data or unlock a replacement lease',async()=>{
  await cache.getOrLoad('page',async()=>{entries.set('page:lock',{value:'new owner',until:20000});return value;},valid);
  expect(entries.has('page')).toBe(false);expect(entries.get('page:lock').value).toBe('new owner');
});
test('Redis errors fail open without masking upstream errors',async()=>{
  redis.get.mockRejectedValue(Error('redis down'));const error=Error('upstream');
  await expect(cache.getOrLoad('page',async()=>{throw error;},valid)).rejects.toBe(error);
  expect(await cache.getOrLoad('page',async()=>value,valid)).toEqual(value);
});
test('cache reads that populate during lease acquisition do not leak the acquired lease',async()=>{
  redis.set.mockImplementationOnce(async key=>{entries.set(key,{value:'lease',until:8000});return 'OK';});
  redis.get.mockResolvedValueOnce(null).mockResolvedValueOnce(JSON.stringify(value));
  const load=jest.fn(async()=>value);await cache.getOrLoad('page',load,valid);
  expect(load).not.toHaveBeenCalled();expect(redis.eval).toHaveBeenCalledWith(expect.any(String),1,'page:lock',expect.any(String));
});

const settle=async()=>{for(let i=0;i<30;i++)await Promise.resolve();};
async function warm(load) {
  await cache.getOrLoad('page',load,valid);
  clock=40000;await cache.getOrLoad('page',load,valid);
  clock=61000;
}
test('frequently requested pages refresh in background in the last 30 seconds',async()=>{
  const fresh={...value,places:[{id:'new'}]};let resolve;
  const load=jest.fn().mockResolvedValueOnce(value).mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));
  await warm(load);
  expect(await cache.getOrLoad('page',load,valid)).toEqual(value);
  await settle();expect(load).toHaveBeenCalledTimes(2);
  expect(entries.get('page').until).toBe(90000);
  expect(await cache.getOrLoad('page',load,valid)).toEqual(value);
  resolve(fresh);await settle();
  expect(entries.get('page').until).toBe(151000);
  expect(await cache.getOrLoad('page',load,valid)).toEqual(fresh);
});
test('infrequent pages do not refresh and cache reads never extend their hard expiry',async()=>{
  const load=jest.fn(async()=>value);
  await cache.getOrLoad('page',load,valid);clock=61000;
  expect(await cache.getOrLoad('page',load,valid)).toEqual(value);
  await settle();expect(load).toHaveBeenCalledTimes(1);
  expect(entries.get('page').until).toBe(90000);
  clock=90000;await cache.getOrLoad('page',load,valid);
  expect(load).toHaveBeenCalledTimes(2);
});
test.each(['rejected','invalid','oversized'])('%s background refresh retains original hard expiry and backs off',async kind=>{
  const load=jest.fn().mockResolvedValueOnce(value);
  if(kind==='rejected')load.mockRejectedValue(Error('upstream'));
  else load.mockResolvedValue(kind==='invalid'?null:{places:['x'.repeat(1024*1024)]});
  await warm(load);
  expect(await cache.getOrLoad('page',load,valid)).toEqual(value);
  await settle();expect(entries.get('page').until).toBe(90000);
  expect(entries.has('page:lock')).toBe(false);
  clock=62000;await cache.getOrLoad('page',load,valid);await settle();
  expect(load).toHaveBeenCalledTimes(2);
  clock=90000;load.mockResolvedValue(value);
  await cache.getOrLoad('page',load,valid);expect(load).toHaveBeenCalledTimes(3);
});
test('separate workers and same-process hits share one refresh lease',async()=>{
  const other=createImageCatalogCache({redis,now:()=>clock,sleep:async ms=>{clock+=ms;}});
  const load=jest.fn().mockResolvedValueOnce(value);let resolve;
  await warm(load);
  clock=40000;await other.getOrLoad('page',load,valid);clock=61000;
  load.mockImplementation(()=>new Promise(r=>{resolve=r;}));
  const results=await Promise.all(Array.from({length:12},(_,i)=>(i%2?cache:other).getOrLoad('page',load,valid)));
  await settle();expect(load).toHaveBeenCalledTimes(2);
  for(const result of results)expect(result).toEqual(value);
  resolve(value);await settle();expect(entries.has('page:lock')).toBe(false);
});
test('a cache miss after hard expiry waits for the local refresh and never returns expired data',async()=>{
  const fresh={places:[{id:'fresh'}]};let resolve;
  const load=jest.fn().mockResolvedValueOnce(value).mockImplementation(()=>new Promise(r=>{resolve=r;}));
  await cache.getOrLoad('page',load,valid);
  clock=60000;await cache.getOrLoad('page',load,valid);
  clock=88000;await cache.getOrLoad('page',load,valid);await settle();
  clock=90001;let finished=false;
  const request=cache.getOrLoad('page',load,valid).then(result=>{finished=true;return result;});
  await settle();expect(finished).toBe(false);expect(load).toHaveBeenCalledTimes(2);
  resolve(fresh);expect(await request).toEqual(fresh);
});
test('expired background owners cannot overwrite a newer catalog or release its lease',async()=>{
  let resolve;const load=jest.fn().mockResolvedValueOnce(value).mockImplementation(()=>new Promise(r=>{resolve=r;}));
  await warm(load);await cache.getOrLoad('page',load,valid);await settle();
  entries.set('page:lock',{value:'replacement',until:100000});
  const newer={places:[{id:'newer'}]};entries.set('page',{value:JSON.stringify(newer),until:150000});
  resolve(value);await settle();
  expect(JSON.parse(entries.get('page').value)).toEqual(newer);
  expect(entries.get('page:lock').value).toBe('replacement');
});
test('Redis refresh lease errors do not fail a cached response or renew its TTL',async()=>{
  const load=jest.fn(async()=>value);await warm(load);
  redis.set.mockRejectedValue(Error('redis'));
  expect(await cache.getOrLoad('page',load,valid)).toEqual(value);await settle();
  expect(load).toHaveBeenCalledTimes(1);expect(entries.get('page').until).toBe(90000);
});
test.each([0,-1,-2])('catalogs with TTL %s are never served as hits',async ttl=>{
  const stale={places:[{id:'stale'}]},fresh={places:[{id:'fresh'}]};
  const original=redis.eval.getMockImplementation();
  redis.eval.mockImplementation((script,...args)=>script.includes('PTTL')
    ? Promise.resolve([JSON.stringify(stale),ttl]) : original(script,...args));
  const load=jest.fn(async()=>fresh);
  expect(await cache.getOrLoad('page',load,valid)).toEqual(fresh);
  expect(load).toHaveBeenCalledTimes(1);
});
test('refresh skips upstream when another worker has already published a fresh catalog',async()=>{
  const load=jest.fn(async()=>value);await warm(load);
  const original=redis.set.getMockImplementation();
  redis.set.mockImplementationOnce(async(...args)=>{
    entries.set('page',{value:JSON.stringify(value),until:clock+90000});
    return original(...args);
  });
  expect(await cache.getOrLoad('page',load,valid)).toEqual(value);await settle();
  expect(load).toHaveBeenCalledTimes(1);expect(entries.has('page:lock')).toBe(false);
});
