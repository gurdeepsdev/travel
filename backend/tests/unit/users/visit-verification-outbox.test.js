import {jest} from '@jest/globals';
const query=jest.fn(),transaction=jest.fn(),error=jest.fn();
jest.unstable_mockModule('../../../src/database/database-manager.js',()=>({default:{transaction}}));
jest.unstable_mockModule('../../../src/realtime/realtime-server.js',()=>({emitUserEvent:jest.fn()}));
jest.unstable_mockModule('../../../src/core/logger/logger.js',()=>({default:{error,warn:jest.fn()}}));
const {processVisitVerificationOutbox,startVisitVerificationOutboxWorker,stopVisitVerificationOutboxWorker}=
  await import('../../../src/realtime/visit-verification-outbox.worker.js');
beforeEach(()=>{
  jest.clearAllMocks();query.mockResolvedValue({rows:[]});transaction.mockImplementation(fn=>fn({query}));
});
afterEach(()=>{stopVisitVerificationOutboxWorker();jest.useRealTimers();});
test('a failed database pass is recoverable and does not expose its error',async()=>{
  transaction.mockRejectedValueOnce(Error('private database details'));
  await processVisitVerificationOutbox();await processVisitVerificationOutbox();
  expect(transaction).toHaveBeenCalledTimes(2);
  expect(error).toHaveBeenCalledWith('Visit verification outbox processing failed.');
});
test('overlapping passes do not concurrently dispatch from one process',async()=>{
  let release;
  transaction.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
  const first=processVisitVerificationOutbox();await processVisitVerificationOutbox();
  expect(transaction).toHaveBeenCalledTimes(1);release();await first;
  await processVisitVerificationOutbox();expect(transaction).toHaveBeenCalledTimes(2);
});
test('worker starts once, polls and stops without keeping a second timer',async()=>{
  jest.useFakeTimers();startVisitVerificationOutboxWorker();startVisitVerificationOutboxWorker();
  expect(jest.getTimerCount()).toBe(1);
  await jest.advanceTimersByTimeAsync(1000);expect(transaction).toHaveBeenCalledTimes(1);
  stopVisitVerificationOutboxWorker();expect(jest.getTimerCount()).toBe(0);
  await jest.advanceTimersByTimeAsync(1000);expect(transaction).toHaveBeenCalledTimes(1);
});
