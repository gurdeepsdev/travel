import {z} from 'zod';
export const reasons=['PRIVACY_CONCERNS','NOT_USING_APP','TOO_MANY_NOTIFICATIONS','TECHNICAL_ISSUES','OTHER'];
export const createSchema=z.object({body:z.object({reasonCode:z.enum(reasons),message:z.string().trim().min(1).max(2000)}).strict()});
export const listSchema=z.object({query:z.object({status:z.enum(['PENDING','APPROVED','REJECTED']).optional(),
  limit:z.coerce.number().int().min(1).max(50).default(20),cursor:z.string().min(1).max(1000).optional()}).strict()});
export const reviewSchema=z.object({params:z.object({requestId:z.uuid()}).strict(),query:z.object({}).strict(),
  body:z.object({message:z.string().trim().min(1).max(1000)}).strict()});
