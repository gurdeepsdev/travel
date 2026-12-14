import Database from '../../database/database-manager.js';
import logger from '../../core/logger/logger.js';
import {resolveExploreImages} from '../explore/services/explore-images.service.js';

export async function resolveItineraryCityImages(itineraries) {
  const requests=new Map(),keys=new Map();
  for(const row of itineraries) {
    const payload=row.itinerary_json;
    if(typeof payload?.city_id!=='string'||!payload.city_id.trim()||payload.city_id.length>255)continue;
    const cityKey=payload.city_id.trim();
    const countryCode=typeof payload.country_code==='string'&&/^[A-Za-z]{2}$/.test(payload.country_code.trim())
      ? payload.country_code.trim().toUpperCase() : null;
    const requestKey=JSON.stringify([cityKey,countryCode]);
    requests.set(requestKey,{request_key:requestKey,city_key:cityKey,country_code:countryCode});
    keys.set(row.id,requestKey);
  }
  if(!requests.size)return new Map();
  try {
    const {rows}=await Database.query(`WITH requested AS (
      SELECT * FROM jsonb_to_recordset($1::jsonb)
        AS r(request_key text,city_key text,country_code text)
    ) SELECT r.request_key,c.id,c.name,n.code AS country_code,
      CASE WHEN c.id::text=lower(r.city_key) THEN 0
        WHEN c.provider_id=r.city_key THEN 1 ELSE 2 END AS priority
      FROM requested r JOIN poi.cities c ON c.is_active IS TRUE AND (
        c.id::text=lower(r.city_key) OR c.provider_id=r.city_key OR
        lower(regexp_replace(c.name,'[[:space:]_-]+',' ','g'))=
          lower(regexp_replace(r.city_key,'[[:space:]_-]+',' ','g')))
      JOIN poi.countries n ON n.id=c.country_id AND n.is_active IS TRUE
      WHERE r.country_code IS NULL OR upper(n.code)=r.country_code`,[JSON.stringify([...requests.values()])]);
    const matches=new Map();
    for(const row of rows) {
      const current=matches.get(row.request_key);
      if(!current||row.priority<current[0].priority)matches.set(row.request_key,[row]);
      else if(row.priority===current[0].priority)current.push(row);
    }
    // Do not guess between same-named cities or use the editable itinerary title as a city.
    const cities=new Map();
    for(const candidates of matches.values())if(candidates.length===1)cities.set(candidates[0].id,candidates[0]);
    const unique=[...cities.values()],batches=[];
    for(let offset=0;offset<unique.length;offset+=20)
      batches.push(resolveExploreImages('cities',unique.slice(offset,offset+20)));
    const resolved=new Map((await Promise.all(batches)).flatMap(images=>[...(images??[])]));
    const images=new Map();
    for(const [itineraryId,key] of keys) {
      const candidates=matches.get(key);
      if(candidates?.length===1)images.set(itineraryId,resolved.get(candidates[0].id)??null);
    }
    return images;
  } catch {
    logger.warn({integration:'itinerary-city-images'},'Verified city images unavailable.');
    return new Map();
  }
}
