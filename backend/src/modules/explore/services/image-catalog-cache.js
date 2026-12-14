import { randomUUID } from 'node:crypto';

const unlock = "if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end return 0";
const publish = "if redis.call('GET',KEYS[1])==ARGV[1] then redis.call('SET',KEYS[2],ARGV[2],'EX',ARGV[3]);redis.call('DEL',KEYS[1]);return 1 end return 0";
const snapshot = "return {redis.call('GET',KEYS[1]),redis.call('PTTL',KEYS[1])}";

export function createImageCatalogCache({redis,ttlSeconds=90,now=Date.now,
  sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))}) {
  const flights=new Map();
  const refreshes=new Map(),activity=new Map();
  const ready=()=>redis.status==='ready';
  async function read(key,valid) {
    const [raw,ttlMs]=await redis.eval(snapshot,1,key);
    if(ttlMs<=0||typeof raw!=='string'||Buffer.byteLength(raw)>1024*1024)return null;
    try {const data=JSON.parse(raw);return valid(data)?{data,ttlMs}:null;} catch {return null;}
  }
  function refreshAhead(key,load,valid,hit,frequent) {
    const state=activity.get(key);
    if(!frequent||hit.ttlMs>30000||!state||state.retryAt>now()||
      refreshes.has(key)||refreshes.size>=256||!ready())return;
    state.retryAt=now()+10000;
    const lockKey=key+':lock',token=randomUUID();
    const refresh=(async()=>{
      let owned=false;
      try {
        owned=await redis.set(lockKey,token,'PX',8000,'NX')==='OK';
        if(!owned)return;
        // Another worker may have refreshed between the cache hit and lease acquisition.
        const current=await read(key,valid);
        if(current&&current.ttlMs>30000)return;
        const data=await load();
        if(valid(data)&&ready()) {
          const raw=JSON.stringify(data);
          if(Buffer.byteLength(raw)<=1024*1024)
            await redis.eval(publish,2,lockKey,key,token,raw,ttlSeconds);
        }
      } catch {
        // Failed refreshes never extend the old value's TTL or fail a cache-hit request.
      } finally {
        if(owned&&ready())try {await redis.eval(unlock,1,lockKey,token);} catch {}
      }
    })().finally(()=>refreshes.delete(key));
    refreshes.set(key,refresh);
  }
  async function cached(key,load,valid,frequent) {
    if(!ready())return load();
    const lockKey=key+':lock',token=randomUUID();
    let owned=false;
    const release=async()=>{if(owned&&ready())try {await redis.eval(unlock,1,lockKey,token);} catch {}};
    try {
      const hit=await read(key,valid);
      if(hit){refreshAhead(key,load,valid,hit,frequent);return hit.data;}
      if(refreshes.has(key)) {
        await refreshes.get(key);
        const refreshed=await read(key,valid);if(refreshed)return refreshed.data;
      }
      owned=await redis.set(lockKey,token,'PX',8000,'NX')==='OK';
      if(!owned) {
        // Cross-process followers wait briefly; never let a stalled lock block the API.
        const deadline=now()+1200;
        while(now()<deadline&&ready()) {
          await sleep(60);
          const hit=await read(key,valid);if(hit)return hit.data;
          owned=await redis.set(lockKey,token,'PX',8000,'NX')==='OK';
          if(owned)break;
        }
      }
      if(owned) {
        // Recheck after acquiring the lease: another process may have just published.
        const hit=await read(key,valid);if(hit){await release();return hit.data;}
      }
    } catch {await release();return load();}
    if(!owned)return load();
    try {
      const data=await load();
      if(valid(data)) {
        const raw=JSON.stringify(data);
        if(Buffer.byteLength(raw)<=1024*1024&&ready()) {
          try {await redis.eval(publish,2,lockKey,key,token,raw,ttlSeconds);} catch {}
        }
      }
      return data;
    } finally {
      await release();
    }
  }
  return {
    getOrLoad(key,load,valid) {
      const previous=activity.get(key),time=now();
      const frequent=!!previous&&time-previous.last<=30000;
      activity.delete(key);
      activity.set(key,{last:time,retryAt:previous?.retryAt??0});
      if(activity.size>256)activity.delete(activity.keys().next().value);
      if(flights.has(key))return flights.get(key);
      // Bound retained promises during high-cardinality cursor traffic.
      if(flights.size>=256)return load();
      const request=cached(key,load,valid,frequent).finally(()=>flights.delete(key));
      flights.set(key,request);
      return request;
    },
  };
}
