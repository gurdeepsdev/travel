import {z} from 'zod';
export const types=z.enum(['USER','POST','MESSAGE','GROUP','COMMUNITY']);
export const reasons=['SPAM','HARASSMENT','HATE_SPEECH','NUDITY_OR_SEXUAL_CONTENT','VIOLENCE','MISINFORMATION','IMPERSONATION','INTELLECTUAL_PROPERTY','OTHER'];
const empty=z.object({}).strict();
const params=z.object({reportType:types,reportId:z.uuid()}).strict();
export const listSchema=z.object({params:empty,body:empty.optional(),query:z.object({
  type:types.optional(),status:z.enum(['PENDING','UNDER_REVIEW','RESOLVED','DISMISSED','ALL']).default('PENDING'),
  search:z.string().trim().min(1).max(100).optional(),reporterId:z.uuid().optional(),targetId:z.uuid().optional(),
  createdFrom:z.iso.datetime({offset:true}).optional(),createdTo:z.iso.datetime({offset:true}).optional(),
  limit:z.coerce.number().int().min(1).max(50).default(20),cursor:z.string().min(1).max(2000).optional(),
}).strict().refine(q=>!q.createdFrom||!q.createdTo||new Date(q.createdFrom)<=new Date(q.createdTo),'Invalid date range')});
export const detailSchema=z.object({params,body:empty.optional(),query:empty});
export const historySchema=z.object({params:z.object({userId:z.uuid()}).strict(),body:empty.optional(),query:z.object({
  scope:z.enum(['received','submitted','owned-entities']).default('received'),type:types.optional(),
  status:z.enum(['PENDING','UNDER_REVIEW','RESOLVED','DISMISSED','ALL']).default('ALL'),
  createdFrom:z.iso.datetime({offset:true}).optional(),createdTo:z.iso.datetime({offset:true}).optional(),
  limit:z.coerce.number().int().min(1).max(50).default(20),cursor:z.string().min(1).max(2000).optional(),
}).strict().refine(q=>!q.createdFrom||!q.createdTo||new Date(q.createdFrom)<=new Date(q.createdTo),'Invalid date range')});
export const reviewSchema=z.object({params,query:empty,body:z.object({
  status:z.enum(['UNDER_REVIEW','RESOLVED','DISMISSED']),expectedStatus:z.enum(['PENDING','UNDER_REVIEW']),message:z.string().trim().min(1).max(500),
}).strict()});
export const submissionSchema=key=>z.object({params:z.object({[key]:z.uuid()}).strict(),query:empty,body:z.object({reasonCode:z.enum(reasons),description:z.string().trim().min(1).max(500).optional()}).strict()});
