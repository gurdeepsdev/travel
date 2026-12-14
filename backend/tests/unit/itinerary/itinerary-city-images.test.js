import {jest} from '@jest/globals';
const query=jest.fn(),resolve=jest.fn(),warn=jest.fn();
jest.unstable_mockModule('../../../src/database/database-manager.js',()=>({default:{query}}));
jest.unstable_mockModule('../../../src/modules/explore/services/explore-images.service.js',()=>({resolveExploreImages:resolve}));
jest.unstable_mockModule('../../../src/core/logger/logger.js',()=>({default:{warn}}));
const {resolveItineraryCityImages}=await import('../../../src/modules/itinerary/itinerary-city-images.js');
const image={id:'approved-city',url:'https://media.artictern.com/delhi.webp',mimeType:'image/webp'};
beforeEach(()=>{jest.clearAllMocks();query.mockResolvedValue({rows:[]});resolve.mockResolvedValue(new Map());});
const itinerary=(id,city_id,country_code)=>({id,itinerary_json:{city_id,country_code,city_name:'Editable trip name',image:{url:'https://untrusted.test/photo.jpg'}}});
test('empty or malformed city identifiers make no database or integration calls',async()=>{
  expect(await resolveItineraryCityImages([])).toEqual(new Map());
  expect(await resolveItineraryCityImages([{id:'a'},itinerary('b',''),itinerary('c',{}),itinerary('d','x'.repeat(256))])).toEqual(new Map());
  expect(query).not.toHaveBeenCalled();expect(resolve).not.toHaveBeenCalled();
});
test('uses only shared admin-verified resolver images, deduplicates cities and never mutates payloads',async()=>{
  const rows=[itinerary('one','Delhi'),itinerary('two','Delhi')],before=structuredClone(rows);
  const key=JSON.stringify(['Delhi',null]);
  query.mockResolvedValue({rows:[{request_key:key,id:'city',name:'Delhi',country_code:'IN',priority:2}]});
  resolve.mockResolvedValue(new Map([['city',image]]));
  expect(await resolveItineraryCityImages(rows)).toEqual(new Map([['one',image],['two',image]]));
  expect(resolve).toHaveBeenCalledWith('cities',[expect.objectContaining({id:'city',name:'Delhi',country_code:'IN'})]);
  expect(JSON.parse(query.mock.calls[0][1][0])).toEqual([{request_key:key,city_key:'Delhi',country_code:null}]);
  expect(rows).toEqual(before);
});
test('explicit unverified null and integration outage never fall back to itinerary or local images',async()=>{
  query.mockResolvedValue({rows:[{request_key:JSON.stringify(['Delhi',null]),id:'city',priority:2}]});
  resolve.mockResolvedValueOnce(new Map([['city',null]])).mockResolvedValueOnce(null);
  for(let i=0;i<2;i++)expect((await resolveItineraryCityImages([itinerary('a','Delhi')])).get('a')).toBeNull();
});
test('ambiguous cities are not guessed; UUID takes precedence over name matches',async()=>{
  const nameKey=JSON.stringify(['Springfield',null]),idKey=JSON.stringify(['uuid-city',null]);
  query.mockResolvedValue({rows:[{request_key:nameKey,id:'c1',priority:2},{request_key:nameKey,id:'c2',priority:2},
    {request_key:idKey,id:'exact',name:'Delhi',country_code:'IN',priority:0},{request_key:idKey,id:'wrong',priority:2}]});
  resolve.mockResolvedValue(new Map([['exact',image]]));
  const result=await resolveItineraryCityImages([itinerary('a','Springfield'),itinerary('b','uuid-city')]);
  expect(result.has('a')).toBe(false);expect(result.get('b')).toEqual(image);
  expect(resolve.mock.calls[0][1].map(c=>c.id)).toEqual(['exact']);
});
test('normalizes optional country code and passes all city keys as SQL parameters',async()=>{
  const city="Delhi' OR true --";
  await resolveItineraryCityImages([itinerary('a',city,' in ')]);
  const [sql,args]=query.mock.calls[0];
  expect(sql).not.toContain(city);expect(JSON.parse(args[0])[0]).toMatchObject({city_key:city,country_code:'IN'});
  expect(sql).toContain('c.is_active IS TRUE');expect(sql).toContain('n.is_active IS TRUE');
  expect(resolve).not.toHaveBeenCalled();
});
test('fifty distinct cities use three batches of at most twenty and preserve all mappings',async()=>{
  const rows=Array.from({length:50},(_,i)=>itinerary(`i${i}`,`City${i}`));
  query.mockResolvedValue({rows:rows.map((row,i)=>({request_key:JSON.stringify([`City${i}`,null]),id:`c${i}`,name:`City${i}`,country_code:'IN',priority:2}))});
  resolve.mockImplementation(async(_kind,cities)=>new Map(cities.map(c=>[c.id,image])));
  expect((await resolveItineraryCityImages(rows)).size).toBe(50);
  expect(resolve.mock.calls.map(call=>call[1].length)).toEqual([20,20,10]);
});
test('lookup/integration errors preserve the list and do not log credentials',async()=>{
  query.mockRejectedValue(Error('integration-private-key'));
  expect(await resolveItineraryCityImages([itinerary('a','Delhi')])).toEqual(new Map());
  expect(JSON.stringify(warn.mock.calls)).not.toContain('integration-private-key');
});
