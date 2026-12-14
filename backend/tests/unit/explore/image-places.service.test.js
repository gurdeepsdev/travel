import { jest } from '@jest/globals';
const get = jest.fn(), query = jest.fn(), listPlaces = jest.fn(), warn = jest.fn();
const redisGet=jest.fn(),redisSet=jest.fn(),redisEval=jest.fn(),cacheValues=new Map();
let cacheTTL=90000;
const cacheRedis={status:'ready',get:redisGet,set:redisSet,eval:redisEval,on:jest.fn()};
jest.unstable_mockModule('../../../src/config/redis.js',()=>({default:{duplicate:()=>cacheRedis}}));
jest.unstable_mockModule('axios', () => ({ default: { get } }));
jest.unstable_mockModule('../../../src/database/database-manager.js', () => ({ default: { query } }));
jest.unstable_mockModule('../../../src/core/logger/logger.js', () => ({ default: { warn } }));
jest.unstable_mockModule('../../../src/modules/explore/repositories/explore.repository.js', () => ({ default: { listPlaces } }));
const { listImagePlaces } = await import('../../../src/modules/explore/services/image-places.service.js');
const original = [process.env.ARTICTERN_IMAGE_API_URL, process.env.ARTICTERN_IMAGE_API_KEY];
const image = { id: 'aws', url: 'https://media.artictern.com/x.jpg', mimeType: 'image/jpeg' };
beforeEach(() => {
  jest.resetAllMocks();
  cacheRedis.status='ready';cacheValues.clear();cacheTTL=90000;
  redisGet.mockImplementation(async key=>cacheValues.get(key)??null);
  redisSet.mockResolvedValue('OK');
  redisEval.mockImplementation(async(_script,count,...args)=>{
    if(_script.includes('PTTL'))return [await redisGet(args[0]),cacheTTL];
    if(count===2)cacheValues.set(args[1],args[3]);return 1;
  });
  process.env.ARTICTERN_IMAGE_API_URL = 'https://dashboard-api.artictern.com/api/integration/v1';
  process.env.ARTICTERN_IMAGE_API_KEY = 'test-secret';
  query.mockResolvedValue({ rows: [{ name: 'Delhi', code: 'IN' }] });
  get.mockResolvedValue({ data: { places: [{ provider: 'google', providerId: 'google-id', title: 'AWS title', description: 'AWS description', image }], pagination: { hasMore: true, nextCursor: 'next' } } });
  listPlaces.mockResolvedValue([{ id: 'local', name: 'Temple', provider: 'GOOGLE_PLACES', provider_id: 'google-id' }]);
});
afterAll(() => {
  ['ARTICTERN_IMAGE_API_URL', 'ARTICTERN_IMAGE_API_KEY'].forEach((key, i) => {
    if (original[i] === undefined) delete process.env[key]; else process.env[key] = original[i];
  });
});
test('one AWS call; matches provider IDs, not unrelated AWS UUIDs; forwards pagination', async () => {
  const result = await listImagePlaces({ cityId: 'city', limit: 20, cursor: 'previous' });
  expect(result.places[0]).toMatchObject({ id: 'local', name: 'AWS title', description: 'AWS description', image });
  expect(result.pagination).toEqual({ hasMore: true, nextCursor: 'next' });
  expect(get).toHaveBeenCalledTimes(1);
  expect(get.mock.calls[0][1]).toMatchObject({ params: { cityName: 'Delhi', countryCode: 'IN', limit: 20, cursor: 'previous' }, timeout: 5000 });
  expect(listPlaces).toHaveBeenCalledWith({ cityId: 'city', limit: 50, imageTargets: [{ provider: 'google', providerId: 'google-id' }] });
});
test('unmatched page preserves cursor to reach subsequent matches', async () => {
  listPlaces.mockResolvedValue([]);
  expect(await listImagePlaces({ cityId: 'city', limit: 20 })).toEqual({ cityId: 'city', places: [], pagination: { hasMore: true, nextCursor: 'next' } });
});
test.each([{ title: null }, { title: '   ' }, { description: undefined }, { description: '' }])(
  'excludes missing AWS content without falling back to VPS values: %j', async (change) => {
    get.mockResolvedValue({ data: { places: [{ provider: 'google', providerId: 'google-id',
      title: 'AWS title', description: 'AWS description', image, ...change }],
      pagination: { hasMore: true, nextCursor: 'next' } } });
    const result = await listImagePlaces({ cityId: 'city', limit: 20 });
    expect(result.places).toEqual([]);
    expect(result.pagination).toEqual({ hasMore: true, nextCursor: 'next' });
    expect(listPlaces).not.toHaveBeenCalled();
  });
test('unknown city makes no AWS call', async () => {
  query.mockResolvedValue({ rows: [] });
  expect((await listImagePlaces({ cityId: 'city', limit: 20 })).places).toEqual([]);
  expect(get).not.toHaveBeenCalled();
});
test('outage returns normal empty response and logs no secrets', async () => {
  get.mockRejectedValue(new Error('test-secret'));
  expect((await listImagePlaces({ cityId: 'city', limit: 20 })).places).toEqual([]);
  expect(JSON.stringify(warn.mock.calls)).not.toContain('test-secret');
});
test('invalid cursor returns validation error', async () => {
  get.mockRejectedValue({ response: { status: 400 } });
  await expect(listImagePlaces({ cityId: 'city', limit: 20, cursor: 'bad' })).rejects.toMatchObject({ statusCode: 400 });
});
test('malformed upstream response does not reach repository', async () => {
  get.mockResolvedValue({ data: { places: [{ image: null }] } });
  expect((await listImagePlaces({ cityId: 'city', limit: 20 })).places).toEqual([]);
  expect(listPlaces).not.toHaveBeenCalled();
});
test('cached catalog preserves response shape and still rechecks current city/POI eligibility',async()=>{
  const first=await listImagePlaces({cityId:'city',limit:20});
  expect(await listImagePlaces({cityId:'city',limit:20})).toEqual(first);
  expect(get).toHaveBeenCalledTimes(1);expect(query).toHaveBeenCalledTimes(2);expect(listPlaces).toHaveBeenCalledTimes(2);
  listPlaces.mockResolvedValue([]);expect((await listImagePlaces({cityId:'city',limit:20})).places).toEqual([]);
  query.mockResolvedValue({rows:[]});expect((await listImagePlaces({cityId:'city',limit:20})).pagination).toEqual({hasMore:false,nextCursor:null});
  expect(get).toHaveBeenCalledTimes(1);
});
test('same page concurrent calls make one catalog request, without coalescing POI filtering',async()=>{
  const results=await Promise.all(Array.from({length:12},()=>listImagePlaces({cityId:'city',limit:20})));
  expect(get).toHaveBeenCalledTimes(1);expect(listPlaces).toHaveBeenCalledTimes(12);
  for(const result of results)expect(result).toEqual(results[0]);
});
test('refresh-ahead hits retain response format and recheck local POIs without awaiting upstream',async()=>{
  const first=await listImagePlaces({cityId:'refresh-city',limit:10});
  cacheTTL=20000;let resolve;
  get.mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));
  expect(await listImagePlaces({cityId:'refresh-city',limit:10})).toEqual(first);
  for(let i=0;i<30;i++)await Promise.resolve();
  expect(get).toHaveBeenCalledTimes(2);
  listPlaces.mockResolvedValue([]);
  expect(await listImagePlaces({cityId:'refresh-city',limit:10})).toEqual({
    cityId:'refresh-city',places:[],pagination:first.pagination,
  });
  expect(query).toHaveBeenCalledTimes(3);expect(listPlaces).toHaveBeenCalledTimes(3);
  resolve({data:{places:[],pagination:{hasMore:false,nextCursor:null}}});
  for(let i=0;i<30;i++)await Promise.resolve();
});
test('keys isolate city, page size, cursor and image integration configuration without exposing secrets',async()=>{
  await listImagePlaces({cityId:'city',limit:20});await listImagePlaces({cityId:'city2',limit:20});
  await listImagePlaces({cityId:'city',limit:10});await listImagePlaces({cityId:'city',limit:20,cursor:'next'});
  process.env.ARTICTERN_IMAGE_API_KEY='rotated-secret';await listImagePlaces({cityId:'city',limit:20});
  expect(get).toHaveBeenCalledTimes(5);
  const keys=redisSet.mock.calls.map(call=>call[0]);expect(new Set(keys).size).toBe(5);
  expect(JSON.stringify(keys)).not.toMatch(/test-secret|rotated-secret|next/);
});
test.each(['offline','read-error','write-error'])('Redis %s preserves normal successful response',async kind=>{
  if(kind==='offline')cacheRedis.status='reconnecting';
  if(kind==='read-error')redisGet.mockRejectedValue(Error('redis private detail'));
  if(kind==='write-error')redisEval.mockRejectedValue(Error('redis private detail'));
  const result=await listImagePlaces({cityId:'city',limit:20});expect(result.places[0].image).toEqual(image);
  expect(JSON.stringify(warn.mock.calls)).not.toContain('redis private detail');
});
test('outage and malformed pages are never cached and next request can recover',async()=>{
  get.mockRejectedValueOnce(Error('outage'));expect((await listImagePlaces({cityId:'city',limit:20})).places).toEqual([]);
  expect((await listImagePlaces({cityId:'city',limit:20})).places).toHaveLength(1);expect(get).toHaveBeenCalledTimes(2);
  expect(cacheValues.size).toBe(1);
});
test('invalid cursor errors are never cached and keep the existing 400 response',async()=>{
  get.mockRejectedValue({response:{status:400}});
  for(let i=0;i<2;i++)await expect(listImagePlaces({cityId:'city',limit:20,cursor:'bad'})).rejects.toMatchObject({statusCode:400,code:'COMMON.VALIDATION_FAILED'});
  expect(get).toHaveBeenCalledTimes(2);expect(cacheValues.size).toBe(0);
});
test('malformed upstream page recovers on retry without caching the empty fallback',async()=>{
  get.mockResolvedValueOnce({data:{places:[{image:null}]}});
  expect((await listImagePlaces({cityId:'city',limit:20})).places).toEqual([]);
  expect((await listImagePlaces({cityId:'city',limit:20})).places).toHaveLength(1);
  expect(get).toHaveBeenCalledTimes(2);
});
test('city rename and upstream URL changes use separate cluster-safe cache keys',async()=>{
  await listImagePlaces({cityId:'city',limit:20});
  query.mockResolvedValue({rows:[{name:'New Delhi',code:'IN'}]});await listImagePlaces({cityId:'city',limit:20});
  process.env.ARTICTERN_IMAGE_API_URL='https://other.artictern.com/api/integration/v1';await listImagePlaces({cityId:'city',limit:20});
  expect(get).toHaveBeenCalledTimes(3);
  for(const [key] of redisSet.mock.calls)expect(key).toMatch(/^explore:image-catalog:v1:\{[a-f0-9]{64}\}:lock$/);
});
