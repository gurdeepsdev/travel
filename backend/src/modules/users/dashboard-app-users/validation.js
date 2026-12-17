import {z} from 'zod';
const empty=z.object({}).strict();
const page=z.object({limit:z.coerce.number().int().min(1).max(50).default(20),cursor:z.string().min(1).max(2000).optional()}).strict();
export const listSchema=z.object({params:empty,body:empty.optional(),query:page.extend({
  search:z.string().trim().min(1).max(100).optional(),
  status:z.string().regex(/^[A-Z_]{1,50}$/).optional(),
  isVerified:z.enum(['true','false']).optional(),
  createdFrom:z.iso.datetime({offset:true}).optional(),createdTo:z.iso.datetime({offset:true}).optional(),
}).refine(v=>!v.createdFrom||!v.createdTo||new Date(v.createdFrom)<=new Date(v.createdTo),'Invalid date range')});
const params=z.object({userId:z.uuid()}).strict();
export const overviewSchema=z.object({params,query:empty,body:empty.optional()});
export const contentSchema=z.object({params,query:page.extend({includeDeleted:z.enum(['true','false']).default('false')}),body:empty.optional()});
