import {z} from 'zod';
const empty=z.object({}).strict();
export const actionSchema=z.object({
  params:z.object({targetType:z.enum(['POST','COMMENT','MESSAGE','USER']),targetId:z.uuid()}).strict(),
  query:empty.optional(),
  body:z.object({action:z.enum(['REMOVE','SUSPEND','FREEZE']),reason:z.string().trim().min(1).max(500),
    idempotencyKey:z.uuid(),expiresAt:z.iso.datetime({offset:true}).optional()}).strict(),
}).superRefine(({params,body},context)=>{
  if((params.targetType==='USER')===(body.action==='REMOVE'))context.addIssue({code:'custom',path:['body','action'],message:'Action does not match target type.'});
  if((body.action==='FREEZE')!==Boolean(body.expiresAt))context.addIssue({code:'custom',path:['body','expiresAt'],message:'Only FREEZE requires expiresAt.'});
});
