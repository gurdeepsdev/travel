import {jest} from '@jest/globals';
import pg from 'pg';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {userInfo} from 'node:os';
import {randomUUID} from 'node:crypto';
let directory,pool,india,usa,delhi;
const resolve=jest.fn();
jest.unstable_mockModule('../../../src/database/database-manager.js',()=>({default:{query:(...args)=>pool.query(...args)}}));
jest.unstable_mockModule('../../../src/modules/explore/services/explore-images.service.js',()=>({resolveExploreImages:resolve}));
const {resolveItineraryCityImages}=await import('../../../src/modules/itinerary/itinerary-city-images.js');
const image={id:'verified',url:'https://media.artictern.com/verified.webp',mimeType:'image/webp'};
const list=async(city_id,country_code)=>resolveItineraryCityImages([{id:'trip',itinerary_json:{city_id,country_code}}]);
(process.env.RUN_ITINERARY_CITY_IMAGES_DB_TESTS==='1'?describe:describe.skip)('itinerary city image lookup on isolated PostgreSQL',()=>{
  beforeAll(async()=>{
    directory=mkdtempSync('/tmp/artictern-itinerary-city-images-');
    execFileSync('initdb',['-D',`${directory}/data`,'--auth=trust','--no-locale','--encoding=UTF8'],{stdio:'pipe'});
    execFileSync('pg_ctl',['-D',`${directory}/data`,'-l',`${directory}/pg.log`,'-o',`-k ${directory} -h ''`,'-w','start'],{stdio:'pipe'});
    pool=new pg.Pool({host:directory,user:userInfo().username,database:'postgres'});
    await pool.query(`CREATE SCHEMA poi;
      CREATE TABLE poi.countries(id uuid PRIMARY KEY,code text,is_active boolean DEFAULT true);
      CREATE TABLE poi.cities(id uuid PRIMARY KEY,name text,provider_id text,country_id uuid,is_active boolean DEFAULT true);`);
  },30000);
  afterAll(async()=>{
    await pool?.end();
    if(directory){try{execFileSync('pg_ctl',['-D',`${directory}/data`,'-m','fast','-w','stop'],{stdio:'pipe'});}finally{rmSync(directory,{recursive:true,force:true});}}
  });
  beforeEach(async()=>{
    await pool.query('TRUNCATE poi.cities,poi.countries');
    [india,usa,delhi]=[randomUUID(),randomUUID(),randomUUID()];
    await pool.query("INSERT INTO poi.countries(id,code) VALUES($1,'IN'),($2,'US')",[india,usa]);
    await pool.query("INSERT INTO poi.cities(id,name,provider_id,country_id) VALUES($1,'New Delhi','ChIJDelhi',$2)",[delhi,india]);
    resolve.mockReset();resolve.mockImplementation(async(_kind,cities)=>new Map(cities.map(city=>[city.id,image])));
  });
  test.each(['uuid','provider','slug','name'])('resolves %s using active local city metadata',async kind=>{
    const key={uuid:delhi.toUpperCase(),provider:'ChIJDelhi',slug:'new-delhi',name:'NEW DELHI'}[kind];
    expect((await list(key)).get('trip')).toEqual(image);
    expect(resolve.mock.calls[0][1][0]).toMatchObject({id:delhi,name:'New Delhi',country_code:'IN'});
  });
  test('unknown, inactive and inactive-country cities never reach the verified image service',async()=>{
    expect((await list('unknown')).size).toBe(0);
    await pool.query('UPDATE poi.cities SET is_active=false WHERE id=$1',[delhi]);
    expect((await list(delhi)).size).toBe(0);
    await pool.query('UPDATE poi.cities SET is_active=true WHERE id=$1',[delhi]);
    await pool.query('UPDATE poi.countries SET is_active=false WHERE id=$1',[india]);
    expect((await list(delhi)).size).toBe(0);expect(resolve).not.toHaveBeenCalled();
  });
  test('ambiguous names require a country or stable identifier, not an arbitrary first match',async()=>{
    const second=randomUUID();
    await pool.query("INSERT INTO poi.cities(id,name,country_id) VALUES($1,'New Delhi',$2)",[second,usa]);
    expect((await list('new_delhi')).size).toBe(0);expect(resolve).not.toHaveBeenCalled();
    expect((await list('new_delhi','US')).get('trip')).toEqual(image);
    expect(resolve.mock.calls[0][1][0].id).toBe(second);
    expect((await list(delhi)).get('trip')).toEqual(image);
  });
  test('untrusted city strings are parameterized; itinerary titles are not used for matching',async()=>{
    expect((await list("' OR true --")).size).toBe(0);
    expect((await resolveItineraryCityImages([{id:'trip',itinerary_json:{city_name:'New Delhi'}}])).size).toBe(0);
    expect(resolve).not.toHaveBeenCalled();
    expect((await pool.query('SELECT count(*)::int AS count FROM poi.cities')).rows[0].count).toBe(1);
  });
});
