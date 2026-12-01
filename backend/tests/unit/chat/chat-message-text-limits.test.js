import {jest} from '@jest/globals';
const userId='11111111-1111-4111-8111-111111111111',conversationId='22222222-2222-4222-8222-222222222222',messageId='33333333-3333-4333-8333-333333333333';
const access=jest.fn(),query=jest.fn();
jest.unstable_mockModule('../../../src/database/database-manager.js',()=>({default:{transaction:fn=>fn({query})}}));
jest.unstable_mockModule('../../../src/modules/chat/chat.repository.js',()=>({default:{access}}));
jest.unstable_mockModule('../../../src/modules/chat/chat-media.service.js',()=>({decorateChatMedia:async(_c,_id,rows)=>rows}));
const {default:messages}=await import('../../../src/modules/chat/chat-messages.service.js');
beforeEach(()=>{
  jest.clearAllMocks();
  const row=text=>({id:messageId,conversation_id:conversationId,sent_by:userId,message_type:'TEXT',message_content:text});
  query.mockImplementation(async(sql,args)=>{
    if(sql.startsWith('INSERT INTO chat.chat_messages'))return{rows:[row(args[2])]};
    if(sql.includes('WHERE id=$1 AND conversation_id=$2 FOR UPDATE'))return{rows:[row('Original')]};
    if(sql.startsWith('UPDATE chat.chat_messages SET message_content'))return{rows:[row(args[1])]};
    return{rows:[]};
  });
});
describe.each(['direct','group','community'])('%s send/edit text limit',type=>{
  beforeEach(()=>access.mockResolvedValue({conversation_type:type,request_status:'ACCEPTED',can_send:true}));
  test('send accepts 4096 characters',async()=>{
    const text='x'.repeat(4096),r=await messages.send(userId,conversationId,{text,clientMessageId:messageId});
    expect(r.message.text).toBe(text);expect(r.created).toBe(true);
  });
  test('edit accepts 4096 characters',async()=>{
    const text='x'.repeat(4096),r=await messages.mutate(userId,conversationId,messageId,'edit',{text});
    expect(r.message.text).toBe(text);
  });
  test.each(['send','edit'])('%s rejects 4097 before writing messages or events',async action=>{
    const text='x'.repeat(4097);
    const call=action==='send'?messages.send(userId,conversationId,{text,clientMessageId:messageId}):messages.mutate(userId,conversationId,messageId,'edit',{text});
    await expect(call).rejects.toMatchObject({statusCode:400,code:'COMMON.VALIDATION_FAILED'});
    expect(query.mock.calls.some(([sql])=>/^(INSERT|UPDATE)/.test(sql))).toBe(false);
  });
});
