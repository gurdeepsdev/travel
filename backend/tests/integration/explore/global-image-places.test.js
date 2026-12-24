import { jest } from '@jest/globals';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import pg from 'pg';
import express from 'express';
import request from 'supertest';
import validate from '../../../src/middleware/validate.middleware.js';
import {getExplorePlacesSchema} from '../../../src/modules/explore/validations/explore.validation.js';
let pool;
const listImagePlaces = jest.fn();
jest.unstable_mockModule('../../../src/modules/explore/services/image-places.service.js', () => ({ listImagePlaces }));
jest.unstable_mockModule('../../../src/database/database-manager.js', () => ({ default: { query: (...args) => pool.query(...args) } }));
jest.unstable_mockModule('../../../src/core/logger/logger.js', () => ({ default: { warn: jest.fn() } }));
const { listGlobalImagePlaces } = await import('../../../src/modules/explore/services/global-image-places.service.js');
jest.unstable_mockModule('../../../src/modules/explore/services/explore.service.js',()=>({default:{getPlaces:listGlobalImagePlaces}}));
const {default:controller}=await import('../../../src/modules/explore/controllers/explore.controller.js');
const app=express();
app.get('/api/v1/explore/places',validate(getExplorePlacesSchema),controller.getPlaces);
const { default: repository } = await import('../../../src/modules/explore/repositories/explore.repository.js');
const suite = process.env.RUN_GLOBAL_IMAGE_PLACES_DB_TESTS === '1' ? describe : describe.skip;
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const image = { id: 'published-image', url: 'https://media.artictern.com/photo.jpg', mimeType: 'image/jpeg' };

suite('Image-backed global places PostgreSQL integration', () => {
  let directory, started = false;
  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'artictern-global-images-'));
    const data = join(directory, 'data');
    execFileSync('initdb', ['-D', data, '--auth=trust', '--no-locale', '--encoding=UTF8'], { stdio: 'pipe' });
    execFileSync('pg_ctl', ['-D', data, '-l', join(directory, 'postgres.log'), '-o', `-k ${directory} -h ''`, '-w', 'start'], { stdio: 'pipe' });
    started = true;
    pool = new pg.Pool({ host: directory, user: userInfo().username, database: 'postgres' });
    await pool.query(`CREATE SCHEMA poi; CREATE SCHEMA media;
      CREATE TABLE poi.countries(id uuid PRIMARY KEY, name text, code text);
      CREATE TABLE poi.cities(id uuid PRIMARY KEY, country_id uuid, name text, official_name text, is_active boolean,
        provider text, provider_id text);
      CREATE TABLE poi.categories(id uuid PRIMARY KEY, name text);
      CREATE TABLE media.assets(id uuid PRIMARY KEY, deleted_at timestamptz, is_public boolean,
        mime_type text, storage_key text, storage_provider text);
      CREATE TABLE poi.places(id uuid PRIMARY KEY, city_id uuid, country_id uuid, category_id uuid,
        provider text, provider_id text, name text, description text, address text, postal_code text,
        latitude double precision, longitude double precision, rating double precision, review_count integer,
        recommended_duration integer, booking_type text, require_ticket boolean, itinerary_worthiness boolean,
        media_id uuid, is_closed boolean);`);
    await pool.query(`INSERT INTO poi.countries VALUES ($1,'India','IN');`, [id(100)]);
    for (const n of [101, 102, 103]) await pool.query(`INSERT INTO poi.cities(id,country_id,name,official_name,is_active) VALUES ($1,$2,$3,$3,$4)`, [id(n), id(100), `City ${n}`, n !== 103]);
    for (const [n, city, lat, lon, rating, closed] of [
      [1, 101, 28.6, 77.2, 5, false], // Highest-rated has no catalog image.
      [2, 101, 28.601, 77.2, 4, false],
      [3, 101, 28.65, 77.2, 4.8, false],
      [4, 102, 19.0, 72.8, 4.9, false],
      [5, 101, 28.6, 77.2, 5, true],
      [6, 103, 28.6, 77.2, 5, false],
      [7, 101, null, null, 4.7, false],
    ]) await pool.query(`INSERT INTO poi.places(id,city_id,country_id,name,provider,provider_id,
        latitude,longitude,rating,review_count,is_closed) VALUES ($1,$2,$3,$4,'GOOGLE_PLACES',$4,$5,$6,$7,100,$8)`,
      [id(n), id(city), id(100), `Local ${n}`, lat, lon, rating, closed]);
  }, 30000);
  beforeEach(async () => {
    await pool.query("UPDATE poi.cities SET provider='GOOGLE_PLACES',provider_id='  parent-google-'||id::text||'  '");
    listImagePlaces.mockReset().mockImplementation(async ({ cityId }) => ({
      places: (cityId === id(101) ? [2, 3, 5, 7] : [4]).map(n => ({ id: id(n),
        name: `Published ${n}`, description: `Description ${n}`, image })),
      pagination: { hasMore: false, nextCursor: null },
    }));
  });
  afterAll(async () => {
    await pool?.end();
    if (started) execFileSync('pg_ctl', ['-D', join(directory, 'data'), '-m', 'immediate', '-w', 'stop'], { stdio: 'pipe' });
    if (directory) rmSync(directory, { recursive: true, force: true });
  });
  test('global ranking filters images before limit; excludes closed/inactive places', async () => {
    const result = await listGlobalImagePlaces({ limit: 2 });
    expect(result.locationApplied).toBe(false);
    expect(result.places.map(p => p.id)).toEqual([id(4), id(3)]);
    expect(result.places[0]).toMatchObject({ name: 'Published 4', description: 'Description 4', image, distanceKm: null });
    expect(listImagePlaces.mock.calls.map(c => c[0].cityId)).not.toContain(id(103));
  });
  test('location radius and distance ordering survive catalog selection', async () => {
    const result = await listGlobalImagePlaces({ latitude: 28.6, longitude: 77.2, radiusKm: 10, limit: 20 });
    expect(result.locationApplied).toBe(true);
    expect(result.places.map(p => p.id)).toEqual([id(2), id(3)]);
    expect(result.places[0].distanceKm).toBeLessThan(result.places[1].distanceKm);
    expect(listImagePlaces.mock.calls.map(c => c[0].cityId)).toEqual([id(101)]);
    const narrow = await listGlobalImagePlaces({ latitude: 28.6, longitude: 77.2, radiusKm: 1, limit: 20 });
    expect(narrow.places.map(p => p.id)).toEqual([id(2)]);
  });
  test('no nearby city returns the existing empty shape without upstream calls', async () => {
    expect(await listGlobalImagePlaces({ latitude: 0, longitude: 0, radiusKm: 1 }))
      .toEqual({ locationApplied: true, places: [] });
    expect(listImagePlaces).not.toHaveBeenCalled();
  });
  test('existing unfiltered repository and city-provider matching still work', async () => {
    const old = await repository.listPlaces({ limit: 1 });
    expect(old[0].id).toBe(id(1));
    const city = await repository.listPlaces({ cityId: id(101), limit: 50,
      imageTargets: [{ provider: 'google', providerId: 'Local 2' }] });
    expect(city.map(p => p.id)).toEqual([id(2)]);
  });
  test('actual parent city Google ID survives catalog enrichment without replacing existing city fields', async () => {
    const result = await listGlobalImagePlaces({ limit: 2 });
    expect(result.places.map(p=>p.id)).toEqual([id(4),id(3)]);
    for (const place of result.places) {
      expect(place.city).toEqual({id:place.id===id(4)?id(102):id(101),
        name:place.id===id(4)?'City 102':'City 101',officialName:place.id===id(4)?'City 102':'City 101',
        googleCityPlaceId:`parent-google-${place.id===id(4)?id(102):id(101)}`});
      expect(place.image).toEqual(image);
      expect(place.city.googleCityPlaceId).not.toBe(`Local ${place.id===id(4)?4:3}`);
    }
  });
  test('HTTP response keeps the existing envelope and exposes parent city identifier',async()=>{
    const response=await request(app).get('/api/v1/explore/places?limit=2');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({success:true,message:'Explore places fetched successfully.',data:{locationApplied:false}});
    expect(Object.keys(response.body.data).sort()).toEqual(['locationApplied','places']);
    expect(response.body.data.places[0]).toMatchObject({id:id(4),name:'Published 4',image,
      city:{id:id(102),name:'City 102',officialName:'City 102',googleCityPlaceId:`parent-google-${id(102)}`}});
  });
  test.each([['GOOGLE_PLACES',null],['GOOGLE_PLACES',''],['GOOGLE_PLACES','   '],['OTHER','not-google'],[null,'not-google']])(
    'missing or non-Google parent mapping is explicit null: %s %s',async(provider,providerId)=>{
      await pool.query('UPDATE poi.cities SET provider=$1,provider_id=$2 WHERE id=$3',[provider,providerId,id(102)]);
      const result=await listGlobalImagePlaces({limit:2});
      expect(result.places[0]).toMatchObject({id:id(4),name:'Published 4',image,city:{id:id(102),googleCityPlaceId:null}});
      expect(result.places[1].city.googleCityPlaceId).toBe(`parent-google-${id(101)}`);
    });
});
