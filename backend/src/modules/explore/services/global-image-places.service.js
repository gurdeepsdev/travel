import repository from '../repositories/explore.repository.js';
import mapper from '../mappers/explore.mapper.js';
import { listImagePlaces } from './image-places.service.js';
import logger from '../../../core/logger/logger.js';

export async function listGlobalImagePlaces({ latitude = null, longitude = null, radiusKm = 50, limit = 10 } = {}) {
  const locationApplied = latitude !== null && longitude !== null;
  const cities = await repository.listImagePlaceCities({ latitude, longitude, radiusKm });
  const content = new Map();
  let nextCity = 0;
  // Bound upstream concurrency, while following every catalog page before ranking.
  await Promise.all(Array.from({ length: Math.min(4, cities.length) }, async () => {
    while (nextCity < cities.length) {
      const city = cities[nextCity++];
      const collected = new Map();
      const seen = new Set();
      let cursor;
      try {
        do {
          const page = await listImagePlaces({ cityId: city.id, limit: 50, cursor });
          for (const place of page.places) collected.set(place.id, place);
          if (!page.pagination.hasMore) break;
          cursor = page.pagination.nextCursor;
          if (!cursor || seen.has(cursor)) {
            collected.clear();
            logger.warn({ integration: 'explore-images' }, 'Repeated global place catalog cursor.');
            break;
          }
          seen.add(cursor);
        } while (true);
        for (const [id, place] of collected) content.set(id, place);
      } catch (error) {
        if (error.code !== 'COMMON.VALIDATION_FAILED') throw error;
        logger.warn({ integration: 'explore-images' }, 'Global place catalog listing failed for a city.');
      }
    }
  }));
  if (!content.size) return { locationApplied, places: [] };
  const rows = await repository.listPlaces({ latitude, longitude, radiusKm, limit,
    imagePlaceIds: [...content.keys()] });
  return { locationApplied, places: rows.map(row => {
    const published = content.get(row.id);
    return { ...mapper.toPlace(row), name: published.name,
      description: published.description, image: published.image };
  }) };
}
