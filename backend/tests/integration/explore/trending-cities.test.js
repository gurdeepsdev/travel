import { jest } from '@jest/globals';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import pg from 'pg';
import express from 'express';
import request from 'supertest';

let pool;
jest.unstable_mockModule('../../../src/database/database-manager.js', () => ({
  default: { query: (...args) => pool.query(...args) },
}));
const { default: router } = await import('../../../src/modules/explore/trending-cities.js');
const suite = process.env.RUN_TRENDING_CITIES_DB_TESTS === '1' ? describe : describe.skip;

suite('Trending cities PostgreSQL/API integration', () => {
  let directory;
  let started = false;
  const originalEnvironment = process.env.NODE_ENV;
  const app = express();
  app.use('/explore/trending-cities', router);
  app.use((error, req, res, next) => res.status(error.statusCode ?? 500).json({ code: error.code }));
  const india = '00000000-0000-4000-8000-000000000001';
  const france = '00000000-0000-4000-8000-000000000002';
  const cityId = n => `00000000-0000-4000-8001-${String(n).padStart(12, '0')}`;
  const migration = readFileSync(new URL('../../../src/database/migrations/097_city_trending_demo_counts.sql', import.meta.url), 'utf8');

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'artictern-trending-'));
    const data = join(directory, 'data');
    execFileSync('initdb', ['-D', data, '--auth=trust', '--no-locale', '--encoding=UTF8'], { stdio: 'pipe' });
    execFileSync('pg_ctl', ['-D', data, '-l', join(directory, 'postgres.log'), '-o', `-k ${directory} -h ''`, '-w', 'start'], { stdio: 'pipe' });
    started = true;
    pool = new pg.Pool({ host: directory, user: userInfo().username, database: 'postgres' });
    await pool.query(`CREATE SCHEMA poi;
      CREATE TABLE poi.countries (id uuid PRIMARY KEY, name text, code text, is_active boolean DEFAULT true);
      CREATE TABLE poi.cities (id uuid PRIMARY KEY, country_id uuid REFERENCES poi.countries(id),
        name text, official_name text, latitude double precision, longitude double precision,
        is_active boolean DEFAULT true);`);
    await pool.query(migration);
    await pool.query(migration);
    await pool.query(`INSERT INTO poi.countries(id,name,code) VALUES ($1,'India','IN'),($2,'France','FR')`, [india, france]);
    for (const [n, name, count, country, active, demoActive] of [
      [1, 'Paris', 100, france, true, true], [2, 'Agra', 80, india, true, true],
      [3, 'Delhi', 80, india, true, true], [4, 'Zero', 0, india, true, true],
      [5, 'Inactive city', 200, india, false, true], [6, 'Inactive demo', 300, india, true, false],
    ]) {
      await pool.query('INSERT INTO poi.cities(id,country_id,name,is_active) VALUES ($1,$2,$3,$4)', [cityId(n), country, name, active]);
      await pool.query(`INSERT INTO poi.city_trending_demo_counts(city_id,demo_been_there_count,seed_batch,is_active)
        VALUES ($1,$2,'isolated-test',$3)`, [cityId(n), count, demoActive]);
    }
  }, 30000);
  beforeEach(() => { process.env.NODE_ENV = 'uat'; });
  afterAll(async () => {
    process.env.NODE_ENV = originalEnvironment;
    await pool?.end();
    if (started) execFileSync('pg_ctl', ['-D', join(directory, 'data'), '-m', 'immediate', '-w', 'stop'], { stdio: 'pipe' });
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  test('public worldwide ranking, deterministic ties, exclusions and nullable coordinates', async () => {
    const res = await request(app).get('/explore/trending-cities').expect(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.cities.map(c => [c.rank, c.name, c.beenThereCount])).toEqual([
      [1, 'Paris', 100], [2, 'Agra', 80], [3, 'Delhi', 80],
    ]);
    expect(res.body.data.cities[0].latitude).toBeNull();
    expect(res.body.data.country).toBeNull();
  });
  test('country code/id equivalence and limit', async () => {
    const byCode = await request(app).get('/explore/trending-cities?countryCode=in&limit=1').expect(200);
    const byId = await request(app).get(`/explore/trending-cities?countryId=${india}&limit=1`).expect(200);
    expect(byId.body.data).toEqual(byCode.body.data);
    expect(byCode.body.data.cities.map(c => c.name)).toEqual(['Agra']);
  });
  test('unknown country 404, bad query 400, production 503', async () => {
    await request(app).get('/explore/trending-cities?countryCode=ZZ').expect(404);
    await request(app).get('/explore/trending-cities?limit=51').expect(400);
    process.env.NODE_ENV = 'production';
    await request(app).get('/explore/trending-cities').expect(503);
  });
  test('inactive country excluded and no eligible rows returns empty list', async () => {
    await pool.query('BEGIN');
    try {
      await pool.query('UPDATE poi.countries SET is_active=false WHERE id=$1', [france]);
      const worldwide = await request(app).get('/explore/trending-cities').expect(200);
      expect(worldwide.body.data.cities.map(c => c.name)).toEqual(['Agra', 'Delhi']);
      await request(app).get('/explore/trending-cities?countryCode=FR').expect(404);
      await pool.query('UPDATE poi.city_trending_demo_counts SET is_active=false');
      const empty = await request(app).get('/explore/trending-cities?countryCode=IN').expect(200);
      expect(empty.body.data.cities).toEqual([]);
    } finally { await pool.query('ROLLBACK'); }
  });
});
