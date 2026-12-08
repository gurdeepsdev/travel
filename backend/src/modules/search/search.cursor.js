import { createHash } from 'node:crypto';
import AppError from '../../core/errors/app-error.js';
const invalid = () => new AppError({ code: 'COMMON.INVALID_CURSOR', message: 'Search cursor is invalid.', statusCode: 400 });
export const searchKey = (userId, options) => createHash('sha256').update(JSON.stringify([
  userId, options.q.toLowerCase(), options.type ?? null, options.scope ?? null,
  options.conversationId ?? null, options.archived ?? null,
])).digest('hex');
export function readSearchCursor(token, key) {
  if (!token) return null;
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(token)) throw invalid();
    const value = JSON.parse(Buffer.from(token, 'base64url').toString());
    if (Object.keys(value).sort().join(',') !== 'id,key,score,time,v' || value.v !== 1 || value.key !== key ||
      !Number.isSafeInteger(value.score) || value.score < 0 || value.score > 1000000000 ||
      typeof value.time !== 'string' || !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}(?::?\d{2})?)?$/.test(value.time) ||
      Number.isNaN(Date.parse(value.time)) || typeof value.id !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.id)) throw invalid();
    return value;
  } catch { throw invalid(); }
}
export const writeSearchCursor = (row, key) => Buffer.from(JSON.stringify({
  v: 1, key, score: row.score, time: row.cursor_time, id: row.id,
})).toString('base64url');
