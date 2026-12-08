import { feedRows, chatRows } from './search.repository.js';
import { searchKey, readSearchCursor, writeSearchCursor } from './search.cursor.js';
import Posts from '../users/repositories/posts.repository.js';

export async function searchFeed(userId, options) {
  const key=searchKey(userId,options), cursor=readSearchCursor(options.cursor,key);
  const rows=await feedRows(userId,options,cursor), items=rows.slice(0,options.limit);
  const results=options.type==='posts' ? await Posts.getPostsByIds({postIds:items.map(r=>r.id),viewerUserId:userId})
    : items.map(r=>r.result);
  return {q:options.q,type:options.type,results,pagination:{hasMore:rows.length>options.limit,
    nextCursor:rows.length>options.limit?writeSearchCursor(items.at(-1),key):null}};
}
export async function searchChat(userId, options) {
  const key=searchKey(userId,options), cursor=readSearchCursor(options.cursor,key);
  const rows=await chatRows(userId,options,cursor), items=rows.slice(0,options.limit);
  return {q:options.q,scope:options.scope,results:items.map(r=>r.result),pagination:{hasMore:rows.length>options.limit,
    nextCursor:rows.length>options.limit?writeSearchCursor(items.at(-1),key):null}};
}
