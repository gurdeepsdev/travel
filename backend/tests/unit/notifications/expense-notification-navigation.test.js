import {readFileSync} from 'node:fs';
import yaml from 'js-yaml';
import {notificationNavigation,notificationPushMetadata} from '../../../src/modules/notifications/notification-navigation.js';
import {notificationTypes} from '../../../src/modules/notifications/notification.types.js';

const itineraryId='11111111-1111-4111-8111-111111111111';
const settlementId='22222222-2222-4222-8222-222222222222';
const row=type=>({type,target:{type:'ITINERARY',id:itineraryId}});
const expenseTypes=Object.entries(notificationTypes).filter(([,rule])=>rule.category==='EXPENSES').map(([type])=>type);

test.each(expenseTypes)('%s opens the expense dashboard without changing the stored target',type=>{
  const notification=Object.freeze({...row(type),target:Object.freeze(row(type).target)});
  expect(notificationNavigation(notification)).toEqual({screen:'EXPENSE_DASHBOARD',
    deepLink:`https://artictern.com/itinerary/${itineraryId}/expenses`,params:{itineraryId}});
  expect(notification.target).toEqual({type:'ITINERARY',id:itineraryId});
});
test.each(['CREATED','CONFIRMED','REJECTED','CANCELLED'])('settlement %s includes validated settlement context for inbox and push',status=>{
  const type='EXPENSE_SETTLEMENT_'+status,notification={...row(type),event_key:`expense:${type}:${settlementId}`};
  const navigation={screen:'EXPENSE_DASHBOARD',deepLink:`https://artictern.com/itinerary/${itineraryId}/expenses?settlementId=${settlementId}`,
    params:{itineraryId,settlementId}};
  expect(notificationNavigation(notification)).toEqual(navigation);
  expect(notificationPushMetadata(notification)).toEqual({navigationScreen:navigation.screen,deepLink:navigation.deepLink,itineraryId,settlementId});
  expect(notificationPushMetadata({...notification,navigation})).toEqual(notificationPushMetadata(notification));
});
test.each([undefined,'legacy-key','expense:EXPENSE_SETTLEMENT_CREATED:not-a-uuid',
  `expense:EXPENSE_SETTLEMENT_CONFIRMED:${settlementId}`,`expense:EXPENSE_SETTLEMENT_CREATED:${settlementId}:extra`])(
  'legacy/malformed/mismatched key %s safely opens dashboard without a fabricated ID',event_key=>{
    const navigation=notificationNavigation({...row('EXPENSE_SETTLEMENT_CREATED'),event_key});
    expect(navigation.params).toEqual({itineraryId});expect(navigation.deepLink).not.toContain('?');
    expect(navigation.screen).toBe('EXPENSE_DASHBOARD');
  });
test('non-settlement action identity is not exposed as an expense or settlement ID',()=>{
  const metadata=notificationPushMetadata({...row('SHARED_EXPENSE_ADDED'),event_key:`expense:SHARED_EXPENSE_ADDED:${settlementId}`,
    amount:'private amount',body:'private ledger text'});
  expect(metadata).toEqual({navigationScreen:'EXPENSE_DASHBOARD',itineraryId,deepLink:`https://artictern.com/itinerary/${itineraryId}/expenses`});
  expect(Object.values(metadata).every(value=>typeof value==='string')).toBe(true);
});
test.each(['TRIP_STARTS_TOMORROW','TRIP_COMPLETED','UNKNOWN_EVENT'])('%s retains ordinary itinerary routing',type=>{
  expect(notificationNavigation({...row(type),category:'EXPENSES'})).toEqual({screen:'ITINERARY',
    deepLink:`https://artictern.com/itinerary/${itineraryId}`,params:{itineraryId}});
});
test('an expense target without itinerary context retains the safe existing fallback',()=>{
  expect(notificationNavigation({type:'SHARED_EXPENSE_ADDED',target:{type:'EXPENSE',id:settlementId}}))
    .toEqual({screen:'NOTIFICATIONS',deepLink:null,params:{expenseId:settlementId}});
});
test.each(['today-apis.yaml','today-apis.bundle.yaml'])('%s documents dashboard navigation and settlement context',file=>{
  const spec=yaml.load(readFileSync(new URL(`../../../${file}`,import.meta.url),'utf8'));
  const navigation=spec.components.schemas.AppNotification.properties.navigation.properties;
  expect(navigation.screen.enum).toContain('EXPENSE_DASHBOARD');
  expect(navigation.params.description).toMatch(/settlementId/);
});
