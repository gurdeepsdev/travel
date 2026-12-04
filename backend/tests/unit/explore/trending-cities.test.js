import { jest } from '@jest/globals';

const query = jest.fn();
const resolveExploreImages = jest.fn();
jest.unstable_mockModule('../../../src/modules/explore/services/explore-images.service.js', () => ({ resolveExploreImages }));
jest.unstable_mockModule('../../../src/database/database-manager.js', () => ({ default: { query } }));
const { listTrendingCities, trendingCitiesSchema } = await import('../../../src/modules/explore/trending-cities.js');
const country = { id: 'b35eb012-7342-48d2-b387-b081a8c0dbb7', name: 'India', code: 'IN' };
const row = { id: '994ea28a-6ad8-4542-9740-c7d8d48696aa', name: 'Delhi', official_name: null,
  latitude: 28.6, longitude: 77.2, country_id: country.id, country_name: country.name,
  country_code: 'IN', demo_been_there_count: 7000 };
const originalEnvironment = process.env.NODE_ENV;
beforeEach(() => { process.env.NODE_ENV = 'uat'; query.mockReset(); resolveExploreImages.mockReset().mockResolvedValue(null); });
afterAll(() => { process.env.NODE_ENV = originalEnvironment; });
const parse = query => trendingCitiesSchema.parse({ params: {}, query }).query;

test('defaults worldwide and maps the documented response without mutating rows', async () => {
  query.mockResolvedValue({ rows: [row] });
  expect(parse({})).toEqual({ limit: 10 });
  const result = await listTrendingCities(parse({}));
  expect(result).toEqual({ scope: 'WORLDWIDE', isDemo: true, countSource: 'UAT_DEMO', country: null,
    cities: [{ rank: 1, id: row.id, name: 'Delhi', officialName: null, latitude: 28.6,
      longitude: 77.2, country, beenThereCount: 7000, image: null }] });
  expect(query.mock.calls[0][1]).toEqual([null, 10]);
  expect(row).not.toHaveProperty('rank');
});

test.each([{ countryCode: ' in ' }, { countryId: country.id }])('filters country %p and resets rank', async filter => {
  query.mockResolvedValueOnce({ rows: [country] }).mockResolvedValueOnce({ rows: [row] });
  const result = await listTrendingCities(parse({ ...filter, limit: '5' }));
  expect(result.scope).toBe('COUNTRY');
  expect(result.country).toEqual(country);
  expect(result.cities[0].rank).toBe(1);
  expect(query.mock.calls[1][1]).toEqual([country.id, 5]);
});

test('SQL excludes inactive/zero/non-demo rows with deterministic ordering and parameterized limit', async () => {
  query.mockResolvedValue({ rows: [] });
  expect((await listTrendingCities(parse({}))).cities).toEqual([]);
  const sql = query.mock.calls[0][0];
  for (const clause of ["d.environment = 'uat'", 'd.is_demo = true', 'd.is_active = true',
    'c.is_active = true', 'n.is_active = true', 'd.demo_been_there_count > 0',
    'ORDER BY d.demo_been_there_count DESC, c.name ASC, c.id ASC', 'LIMIT $2']) {
    expect(sql).toContain(clause);
  }
});

test.each(['production', 'development', 'test'])('blocks dummy data in %s without database reads', async env => {
  process.env.NODE_ENV = env;
  await expect(listTrendingCities(parse({}))).rejects.toMatchObject({ statusCode: 503,
    code: 'EXPLORE.TRENDING_NOT_AVAILABLE' });
  expect(query).not.toHaveBeenCalled();
  expect(resolveExploreImages).not.toHaveBeenCalled();
});

test('unknown/inactive country returns 404 without querying counts', async () => {
  query.mockResolvedValue({ rows: [] });
  await expect(listTrendingCities(parse({ countryCode: 'ZZ' }))).rejects.toMatchObject({ statusCode: 404 });
  expect(query).toHaveBeenCalledTimes(1);
  expect(query.mock.calls[0][0]).toContain('is_active = true');
});

test('database errors propagate rather than returning fake success', async () => {
  query.mockRejectedValue(new Error('database unavailable'));
  await expect(listTrendingCities(parse({}))).rejects.toThrow('database unavailable');
});

test.each([{ limit: 0 }, { limit: 51 }, { limit: '1.5' }, { limit: 'x' },
  { countryCode: 'IND' }, { countryCode: '' }, { countryId: 'invalid' },
  { countryId: country.id, countryCode: 'IN' }, { unexpected: true }, { limit: ['1', '2'] }])(
  'rejects invalid query %p', query => { expect(() => parse(query)).toThrow(); });

test('uses the shared city image resolver without changing rank or count', async () => {
  query.mockResolvedValue({ rows: [row] });
  const image = { id: 'city-photo', url: 'https://images.example.com/delhi.jpg', mimeType: 'image/jpeg' };
  resolveExploreImages.mockResolvedValue(new Map([[row.id, image]]));
  const result = await listTrendingCities(parse({ countryCode: undefined }));
  expect(resolveExploreImages).toHaveBeenCalledWith('cities', [row]);
  expect(result.cities[0]).toMatchObject({ rank: 1, beenThereCount: 7000, image });
});

test('explicit resolver null overrides local image, matching Explore cities', async () => {
  query.mockResolvedValue({ rows: [{ ...row, image_asset_id: row.id, image_storage_provider: 'local', image_storage_key: 'icon.png' }] });
  resolveExploreImages.mockResolvedValue(new Map([[row.id, null]]));
  expect((await listTrendingCities(parse({}))).cities[0].image).toBeNull();
});

test('missing integration/outage preserves the existing local city image', async () => {
  query.mockResolvedValue({ rows: [{ ...row, image_asset_id: row.id, image_storage_provider: 'local',
    image_storage_key: 'icon.png', image_is_public: true, image_mime_type: 'image/png' }] });
  expect((await listTrendingCities(parse({}))).cities[0].image).toEqual({
    id: row.id, url: `/api/v1/media/assets/${row.id}/content`, mimeType: 'image/png',
  });
});

test('resolves all 50 cities in bounded batches and preserves ordering', async () => {
  const rows = Array.from({ length: 50 }, (_, i) => ({ ...row, id: `city-${i}` }));
  query.mockResolvedValue({ rows });
  resolveExploreImages.mockImplementation(async (kind, batch) => new Map(batch.map(r => [r.id, {
    id: r.id, url: `https://images.example.com/${r.id}.jpg`, mimeType: 'image/jpeg',
  }])));
  const result = await listTrendingCities(parse({ limit: 50 }));
  expect(resolveExploreImages.mock.calls.map(c => c[1].length)).toEqual([20, 20, 10]);
  expect(result.cities.map(c => c.id)).toEqual(rows.map(r => r.id));
  expect(result.cities.every(c => c.image.id === c.id)).toBe(true);
});

test('empty ranking does not call image integration', async () => {
  query.mockResolvedValue({ rows: [] });
  await listTrendingCities(parse({}));
  expect(resolveExploreImages).not.toHaveBeenCalled();
});
