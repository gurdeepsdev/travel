import {z} from 'zod';
const empty=z.object({}).strict();
export const ownedSchema=z.object({params:z.object({attemptId:z.uuid()}).strict(),query:empty,body:empty.optional()});
export const publicSchema=z.object({params:z.object({token:z.string().regex(/^[A-Za-z0-9_-]{43}$/)}).strict(),query:empty,body:empty.optional()});
