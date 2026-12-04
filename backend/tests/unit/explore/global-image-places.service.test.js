import { jest } from '@jest/globals';
const listImagePlaces = jest.fn(), listPlaces = jest.fn(), listImagePlaceCities = jest.fn(), warn = jest.fn();
jest.unstable_mockModule('../../../src/modules/explore/services/image-places.service.js', () => ({ listImagePlaces }));
jest.unstable_mockModule('../../../src/modules/explore/repositories/explore.repository.js', () => ({ default: { listPlaces, listImagePlaceCities } }));
jest.unstable_mockModule('../../../src/core/logger/logger.js', () => ({ default: { warn } }));
const { listGlobalImagePlaces } = await import('../../../src/modules/explore/services/global-image-places.service.js');
const image = { id: 'image', url: 'https://media.artictern.com/poi.jpg', mimeType: 'image/jpeg' };
const place = { id: 'local-id', name: 'Published title', description: 'Published description', image };
const page = (places, cursor = null) => ({ places, pagination: { hasMore: Boolean(cursor), nextCursor: cursor } });
beforeEach(() => {
  jest.resetAllMocks();
  listImagePlaceCities.mockResolvedValue([{ id: 'city' }]);
  listImagePlaces.mockResolvedValue(page([place]));
  listPlaces.mockResolvedValue([{ id: place.id, name: 'Local title', latitude: 28, longitude: 77,
    distance_km: 1.234, city_id: 'city' }]);
});
test('uses published catalog content, local IDs and existing response shape', async () => {
  const result = await listGlobalImagePlaces();
  expect(Object.keys(result).sort()).toEqual(['locationApplied', 'places']);
  expect(result.locationApplied).toBe(false);
  expect(result.places[0]).toMatchObject({ ...place, distanceKm: 1.23 });
  expect(listPlaces).toHaveBeenCalledWith({ latitude: null, longitude: null, radiusKm: 50, limit: 10,
    imagePlaceIds: ['local-id'] });
});
test('forwards location/radius/limit to final DB ranking and location to city eligibility', async () => {
  const options = { latitude: 28.6, longitude: 77.2, radiusKm: 3, limit: 2 };
  expect((await listGlobalImagePlaces(options)).locationApplied).toBe(true);
  expect(listImagePlaceCities).toHaveBeenCalledWith({ latitude: 28.6, longitude: 77.2, radiusKm: 3 });
  expect(listPlaces).toHaveBeenCalledWith({ ...options, imagePlaceIds: ['local-id'] });
});
test('follows empty/unmatched pages and all cities before applying the final limit', async () => {
  listImagePlaceCities.mockResolvedValue([{ id: 'city' }, { id: 'second-city' }]);
  listImagePlaces.mockImplementation(async ({ cityId, cursor }) => cityId === 'second-city'
    ? page([{ ...place, id: 'second' }]) : cursor ? page([place]) : page([], 'next'));
  await listGlobalImagePlaces({ limit: 1 });
  expect(listImagePlaces).toHaveBeenCalledWith({ cityId: 'city', limit: 50, cursor: 'next' });
  expect(new Set(listPlaces.mock.calls[0][0].imagePlaceIds)).toEqual(new Set(['local-id', 'second']));
  expect(listPlaces.mock.calls[0][0].limit).toBe(1);
});
test('keeps final database ordering, not catalog arrival order', async () => {
  listImagePlaces.mockResolvedValue(page([place, { ...place, id: 'second' }]));
  listPlaces.mockResolvedValue([{ id: 'second' }, { id: 'local-id' }]);
  expect((await listGlobalImagePlaces()).places.map(p => p.id)).toEqual(['second', 'local-id']);
});
test('no eligible cities or no image matches returns empty without DB ranking', async () => {
  listImagePlaceCities.mockResolvedValue([]);
  expect(await listGlobalImagePlaces()).toEqual({ locationApplied: false, places: [] });
  expect(listImagePlaces).not.toHaveBeenCalled();
  listImagePlaceCities.mockResolvedValue([{ id: 'city' }]);
  listImagePlaces.mockResolvedValue(page([]));
  expect((await listGlobalImagePlaces()).places).toEqual([]);
  expect(listPlaces).not.toHaveBeenCalled();
});
test('catalog failure and repeated cursor do not loop or leak secrets', async () => {
  listImagePlaces.mockRejectedValueOnce(Object.assign(new Error('secret-key'), { code: 'COMMON.VALIDATION_FAILED' }));
  expect((await listGlobalImagePlaces()).places).toEqual([]);
  listImagePlaces.mockResolvedValue(page([place], 'repeated'));
  expect((await listGlobalImagePlaces()).places).toEqual([]);
  expect(listImagePlaces).toHaveBeenCalledTimes(3);
  expect(JSON.stringify(warn.mock.calls)).not.toContain('secret-key');
});
test('local DB errors propagate rather than returning fake success', async () => {
  listPlaces.mockRejectedValue(new Error('DB failed'));
  await expect(listGlobalImagePlaces()).rejects.toThrow('DB failed');
  listImagePlaces.mockRejectedValue(new Error('city DB failed'));
  await expect(listGlobalImagePlaces()).rejects.toThrow('city DB failed');
});
test('upstream concurrency is bounded to four cities', async () => {
  listImagePlaceCities.mockResolvedValue(Array.from({ length: 9 }, (_, i) => ({ id: String(i) })));
  let active = 0, peak = 0;
  listImagePlaces.mockImplementation(async () => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, 2));
    active--;
    return page([]);
  });
  await listGlobalImagePlaces();
  expect(peak).toBe(4);
});
