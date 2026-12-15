import {parsePhoneNumberFromString} from 'libphonenumber-js/max';

export function normalizePhone(value) {
  if(typeof value!=='string')return null;
  const raw=value.trim();
  if(!/^(?:[0-9]{10}|\+[1-9][0-9]{1,14})$/.test(raw))return null;
  const phone=parsePhoneNumberFromString(raw,{defaultCountry:'IN',extract:false});
  return phone?.isValid()&&(raw.startsWith('+')||phone.country==='IN')?phone.number:null;
}
