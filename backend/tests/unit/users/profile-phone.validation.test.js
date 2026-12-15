import {normalizePhone} from '../../../src/modules/users/phone/profile-phone.validation.js';
test.each([['9876543210','+919876543210'],[' +919876543210 ','+919876543210'],['+14155552671','+14155552671']])('normalizes %s', (value,expected)=>expect(normalizePhone(value)).toBe(expected));
test.each(['123','+00000000000','+919876543210 ext 1','98765abc10','+91 9876543210',null,123, '1'.repeat(100)])('rejects invalid phone %s',value=>expect(normalizePhone(value)).toBeNull());
