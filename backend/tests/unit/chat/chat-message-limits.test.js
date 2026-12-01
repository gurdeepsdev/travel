import { validateMessageLimits } from '../../../src/modules/chat/chat-message-limits.js';
import { sendMessageSchema, editMessageSchema, requestMessageSchema } from '../../../src/modules/chat/chat.validation.js';
const conversationId='11111111-1111-4111-8111-111111111111';
const clientMessageId='22222222-2222-4222-8222-222222222222';
test.each(['direct','group','community'])('%s accepts 512, 513 and 4096 characters and rejects 4097',type=>{
  for(const length of [512,513,4096])expect(()=>validateMessageLimits({conversation_type:type},{text:'x'.repeat(length)})).not.toThrow();
  expect(()=>validateMessageLimits({conversation_type:type},{text:'x'.repeat(4097)})).toThrow('4096 characters');
  try{validateMessageLimits({conversation_type:type},{text:'x'.repeat(4097)});throw Error('Expected validation failure');}
  catch(error){expect(error).toMatchObject({statusCode:400,code:'COMMON.VALIDATION_FAILED',details:{fieldErrors:{body:['Message cannot exceed 4096 characters.']}}});}
});
test.each(['direct','group'])('%s retains ten attachments with a 4096-character message',type=>{
  expect(()=>validateMessageLimits({conversation_type:type},{text:'x'.repeat(4096),assetIds:Array(10)})).not.toThrow();
});
test('community permits attachment-only messages with five IDs but rejects six',()=>{
  expect(()=>validateMessageLimits({conversation_type:'community'},{assetIds:Array(5)})).not.toThrow();
  expect(()=>validateMessageLimits({conversation_type:'community'},{assetIds:Array(6)})).toThrow('5 attachments');
});
test.each([sendMessageSchema,editMessageSchema])('send/edit schema admits 4096 boundary for every chat type and rejects overflow',schema=>{
  const params={conversationId,messageId:clientMessageId};
  const body=schema===sendMessageSchema?{clientMessageId}:{};
  const input={params:schema===sendMessageSchema?{conversationId}:params,query:{},body:{...body,text:'x'.repeat(4096)}};
  expect(schema.safeParse(input).success).toBe(true);
  input.body.text+='x';expect(schema.safeParse(input).success).toBe(false);
});
test('pending direct-request introduction remains capped at 512 characters',()=>{
  const input={params:{conversationId},query:{},body:{clientMessageId,text:'x'.repeat(512)}};
  expect(requestMessageSchema.safeParse(input).success).toBe(true);
  input.body.text+='x';expect(requestMessageSchema.safeParse(input).success).toBe(false);
});
test('attachment limits and content requirements remain unchanged in send schema',()=>{
  const ids=Array.from({length:11},(_,i)=>`33333333-3333-4333-8333-${String(i).padStart(12,'0')}`);
  const parse=body=>sendMessageSchema.safeParse({params:{conversationId},query:{},body:{clientMessageId,...body}}).success;
  expect(parse({assetIds:ids.slice(0,10)})).toBe(true);expect(parse({assetIds:ids})).toBe(false);
  expect(parse({})).toBe(false);expect(parse({text:'   '})).toBe(false);
});
test('emoji text keeps the existing UTF-16 length semantics',()=>{
  expect(()=>validateMessageLimits({conversation_type:'group'},{text:'👍'.repeat(2048)})).not.toThrow();
  expect(()=>validateMessageLimits({conversation_type:'group'},{text:'👍'.repeat(2049)})).toThrow('4096 characters');
});
