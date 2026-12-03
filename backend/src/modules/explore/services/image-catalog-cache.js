import { randomUUID } from 'node:crypto';

const unlock = "if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end return 0";
const publish = "if redis.call('GET',KEYS[1])==ARGV[1] then redis.call('SET',KEYS[2],ARGV[2],'EX',ARGV[3]);redis.call('DEL',KEYS[1]);return 1 end return 0";

export function createImageCatalogCache({redis,ttlSeconds=90,now=Date.now,
  sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))}) {
  const flights=new Map();
  const ready=()=>redis.status==='ready';
  async function read(key,valid) {
    const raw=await redis.get(key);
    if(typeof raw!=='string'||Buffer.byteLength(raw)>1024*1024)return null;
    try {const data=JSON.parse(raw);return valid(data)?data:null;} catch {return null;}
  }
  async function cached(key,load,valid) {
    if(!ready())return load();
    const lockKey=key+':lock',token=randomUUID();
    let owned=false;
    const release=async()=>{if(owned&&ready())try {await redis.eval(unlock,1,lockKey,token);} catch {}};
    try {
      const hit=await read(key,valid);if(hit)return hit;
      owned=await redis.set(lockKey,token,'PX',8000,'NX')==='OK';
      if(!owned) {
        // Cross-process followers wait briefly; never let a stalled lock block the API.
        const deadline=now()+1200;
        while(now()<deadline&&ready()) {
          await sleep(60);
          const hit=await read(key,valid);if(hit)return hit;
          owned=await redis.set(lockKey,token,'PX',8000,'NX')==='OK';
          if(owned)break;
        }
      }
      if(owned) {
        // Recheck after acquiring the lease: another process may have just published.
        const hit=await read(key,valid);if(hit){await release();return hit;}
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
      if(flights.has(key))return flights.get(key);
      // Bound retained promises during high-cardinality cursor traffic.
      if(flights.size>=256)return load();
      const request=cached(key,load,valid).finally(()=>flights.delete(key));
      flights.set(key,request);
      return request;
    },
  };
}
