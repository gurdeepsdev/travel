import { Router } from 'express';
import { z } from 'zod';
import Database from '../../database/database-manager.js';
import AppError from '../../core/errors/app-error.js';
import Response from '../../core/response/index.js';
import validate from '../../middleware/validate.middleware.js';
import ExploreMapper from './mappers/explore.mapper.js';
import { resolveExploreImages } from './services/explore-images.service.js';

export const trendingCitiesSchema = z.object({
  params: z.object({}).strict(),
  body: z.unknown().optional(),
  query: z.object({
    countryId: z.string().uuid().optional(),
    countryCode: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(10),
  }).strict().refine(q => !(q.countryId && q.countryCode), {
    message: 'Provide countryId or countryCode, not both.',
  }),
});

export async function listTrendingCities({ countryId, countryCode, limit = 10 }) {
  if (process.env.NODE_ENV !== 'uat') {
    throw new AppError({ code: 'EXPLORE.TRENDING_NOT_AVAILABLE',
      message: 'Trending cities demo is available only in UAT.', statusCode: 503 });
  }
  let country = null;
  if (countryId || countryCode) {
    const result = await Database.query(`
      SELECT id, name, code FROM poi.countries
      WHERE is_active = true AND ($1::uuid IS NULL OR id = $1)
        AND ($2::text IS NULL OR code = $2)`, [countryId ?? null, countryCode ?? null]);
    country = result.rows[0] ?? null;
    if (!country) throw new AppError({ code: 'EXPLORE.COUNTRY_NOT_FOUND',
      message: 'Country not found.', statusCode: 404 });
  }
  const { rows } = await Database.query(`
    SELECT c.id, c.name, c.official_name, c.latitude, c.longitude,
      n.id AS country_id, n.name AS country_name, n.code AS country_code,
      d.demo_been_there_count,
      COALESCE(city_icon.id, cover_asset.id) AS image_asset_id,
      COALESCE(city_icon.storage_provider, cover_asset.storage_provider) AS image_storage_provider,
      COALESCE(city_icon.storage_key, cover_asset.storage_key) AS image_storage_key,
      COALESCE(city_icon.mime_type, cover_asset.mime_type) AS image_mime_type,
      COALESCE(city_icon.is_public, cover_asset.is_public, false) AS image_is_public
    FROM poi.city_trending_demo_counts d
    JOIN poi.cities c ON c.id = d.city_id AND c.is_active = true
    JOIN poi.countries n ON n.id = c.country_id AND n.is_active = true
    LEFT JOIN media.assets city_icon ON city_icon.id = c.icon_asset_id
      AND city_icon.deleted_at IS NULL AND city_icon.is_public IS TRUE
    LEFT JOIN LATERAL (
      SELECT a.id, a.storage_provider, a.storage_key, a.mime_type, a.is_public
      FROM poi.places p
      JOIN media.assets a ON a.id = p.media_id
        AND a.deleted_at IS NULL AND a.is_public IS TRUE AND a.mime_type LIKE 'image/%'
      WHERE p.city_id = c.id AND COALESCE(p.is_closed, false) IS FALSE
      ORDER BY p.rating DESC NULLS LAST, p.review_count DESC, p.id ASC
      LIMIT 1
    ) cover_asset ON true
    WHERE d.environment = 'uat' AND d.is_demo = true AND d.is_active = true
      AND d.demo_been_there_count > 0 AND ($1::uuid IS NULL OR n.id = $1)
    ORDER BY d.demo_been_there_count DESC, c.name ASC, c.id ASC
    LIMIT $2`, [country?.id ?? null, limit]);
  // The shared resolver accepts at most 20 cities per batch; trending supports 50.
  const batches = [];
  for (let offset = 0; offset < rows.length; offset += 20) {
    batches.push(resolveExploreImages('cities', rows.slice(offset, offset + 20)));
  }
  const resolvedImages = new Map((await Promise.all(batches)).flatMap(images => [...(images ?? [])]));
  return {
    scope: country ? 'COUNTRY' : 'WORLDWIDE', isDemo: true,
    countSource: 'UAT_DEMO', country,
    cities: rows.map((row, index) => ({
      rank: index + 1, id: row.id, name: row.name, officialName: row.official_name,
      latitude: row.latitude, longitude: row.longitude,
      country: { id: row.country_id, name: row.country_name, code: row.country_code },
      beenThereCount: row.demo_been_there_count,
      image: resolvedImages.has(row.id)
        ? resolvedImages.get(row.id)
        : ExploreMapper.toCity(row).image,
    })),
  };
}

const router = Router();
router.get('/', validate(trendingCitiesSchema), async (req, res, next) => {
  try {
    return Response.success(res, await listTrendingCities(req.validated.query),
      'Trending cities fetched successfully.');
  } catch (error) { return next(error); }
});
export default router;
