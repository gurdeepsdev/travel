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
