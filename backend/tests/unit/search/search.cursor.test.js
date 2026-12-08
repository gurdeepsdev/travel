import {searchKey,readSearchCursor,writeSearchCursor} from '../../../src/modules/search/search.cursor.js';
const options={q:'Delhi',type:'posts'},key=searchKey('viewer',options);
const row={score:3000000,cursor_time:'2026-12-08 10:01:02.123456',id:'11111111-1111-4111-8111-111111111111'};
test('cursor preserves score and microseconds and ignores query case',()=>{
  const parsed=readSearchCursor(writeSearchCursor(row,key),key);
  expect(parsed).toMatchObject({score:row.score,time:row.cursor_time,id:row.id});
  expect(searchKey('viewer',{...options,q:'delhi'})).toBe(key);
});
test.each(['invalid','a!b',Buffer.from('null').toString('base64url'),Buffer.from('{}').toString('base64url')])('rejects malformed cursor %s',token=>{
  expect(()=>readSearchCursor(token,key)).toThrow(expect.objectContaining({statusCode:400}));
});
test.each([{score:-1},{score:1.2},{cursor_time:'tomorrow'},{cursor_time:'1'},{id:'invalid'}])('rejects invalid cursor values %p',changes=>{
  expect(()=>readSearchCursor(writeSearchCursor({...row,...changes},key),key)).toThrow();
});
test('cursor cannot cross user, scope or filters',()=>{
  const token=writeSearchCursor(row,key);
  for(const alternate of [searchKey('other',options),searchKey('viewer',{...options,type:'users'}),searchKey('viewer',{q:'Delhi',scope:'messages',archived:true})])expect(()=>readSearchCursor(token,alternate)).toThrow();
});
