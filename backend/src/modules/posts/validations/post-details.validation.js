import {z} from 'zod';

export const getPostDetailsSchema=z.object({
  params:z.object({postId:z.string().trim().uuid('Post ID must be a valid UUID.')}).strict(),
  query:z.object({}).strict(),
  body:z.object({}).strict().optional(),
});
