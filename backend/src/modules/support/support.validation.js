import {z} from 'zod';
export const categories=['GENERAL','ACCOUNT','TECHNICAL','FEEDBACK','OTHER'];
export const statuses=['OPEN','IN_PROGRESS','WAITING_FOR_USER','RESOLVED','CLOSED'];
const empty=z.object({}).strict();
const text=max=>z.string().trim().min(1).max(max).refine(value=>!value.includes('\0'),'NUL is not allowed.');
const pagination={limit:z.coerce.number().int().min(1).max(50).default(20),cursor:z.string().min(1).max(1000).optional()};
export const createSchema=z.object({params:empty,query:empty,body:z.object({
  subject:text(150),category:z.enum(categories).default('GENERAL'),message:text(4000),clientRequestId:z.uuid(),
}).strict()});
export const listSchema=z.object({params:empty,body:empty.optional(),query:z.object({
  ...pagination,status:z.enum([...statuses,'ALL']).default('ALL'),
}).strict()});
export const detailSchema=z.object({params:z.object({ticketId:z.uuid()}).strict(),body:empty.optional(),query:z.object(pagination).strict()});
export const replySchema=z.object({params:z.object({ticketId:z.uuid()}).strict(),query:empty,body:z.object({message:text(4000),clientRequestId:z.uuid()}).strict()});
