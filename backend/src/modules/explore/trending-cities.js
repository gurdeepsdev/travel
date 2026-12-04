import { Router } from 'express';
import { z } from 'zod';
import Database from '../../database/database-manager.js';
import AppError from '../../core/errors/app-error.js';
import Response from '../../core/response/index.js';
import validate from '../../middleware/validate.middleware.js';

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
      d.demo_been_there_count
    FROM poi.city_trending_demo_counts d
    JOIN poi.cities c ON c.id = d.city_id AND c.is_active = true
    JOIN poi.countries n ON n.id = c.country_id AND n.is_active = true
    WHERE d.environment = 'uat' AND d.is_demo = true AND d.is_active = true
      AND d.demo_been_there_count > 0 AND ($1::uuid IS NULL OR n.id = $1)
    ORDER BY d.demo_been_there_count DESC, c.name ASC, c.id ASC
    LIMIT $2`, [country?.id ?? null, limit]);
  return {
    scope: country ? 'COUNTRY' : 'WORLDWIDE', isDemo: true,
    countSource: 'UAT_DEMO', country,
    cities: rows.map((row, index) => ({
      rank: index + 1, id: row.id, name: row.name, officialName: row.official_name,
      latitude: row.latitude, longitude: row.longitude,
      country: { id: row.country_id, name: row.country_name, code: row.country_code },
      beenThereCount: row.demo_been_there_count,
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
