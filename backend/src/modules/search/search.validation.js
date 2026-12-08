import { z } from 'zod';
const base = z.object({
  q: z.string().trim().min(2).max(100).refine(v=>!/[\u0000-\u001f\u007f]/.test(v),'Control characters are not allowed.'),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().min(1).max(2048).optional(),
});
const request = query => z.object({ params: z.object({}).strict(), body: z.object({}).strict().optional(), query });
export const feedSearchSchema = request(base.extend({ type: z.enum(['posts','users','cities','places']).default('posts') }).strict());
export const chatSearchSchema = request(base.extend({
  scope: z.enum(['conversations','messages']).default('conversations'),
  conversationId: z.string().uuid().optional(),
  archived: z.enum(['true','false']).default('false').transform(v => v === 'true'),
}).strict().refine(q => !q.conversationId || q.scope === 'messages', 'conversationId requires scope=messages.'));
