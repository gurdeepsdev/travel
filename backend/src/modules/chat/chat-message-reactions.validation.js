import {z} from 'zod';
import {reactionSchema} from './chat.validation.js';

export const listMessageReactionsSchema = reactionSchema.extend({
  body: z.object({}).strict().optional(),
  query: z.object({
    limit: z.coerce.number().int().min(1).max(50).default(20),
    cursor: z.string().trim().min(1).max(1000).optional(),
    reaction: reactionSchema.shape.body.shape.reaction.optional(),
  }).strict(),
});
