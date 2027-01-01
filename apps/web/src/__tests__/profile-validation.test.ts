import { expect, it } from 'vitest';
import { validateProfileFields, validateServiceFields } from '@/lib/profile-validation';

it.each([
  {nameAr:'   '}, {nameAr:'!!!'}, {nameAr:'س'.repeat(201)}, {city:'س'.repeat(101)},
  {nameEn:123}, {contactEmail:'invalid'}, {phone:'abc'}, {contactPhone:'123'}, {crNumber:'123'},
])('rejects invalid profile fields: %j', body => expect(validateProfileFields(body)).toBeTruthy());

it('accepts ordinary Arabic organization names and international contact details', () => {
  expect(validateProfileFields({nameAr:'مسارات للسفر والسياحة',nameEn:'Masarat & Co.',phone:'+966 50 123 4567',contactEmail:'agency@example.com',crNumber:'1010000000'})).toBeNull();
  expect(validateProfileFields({logoUrl:'unchanged'})).toBeNull();
  expect(validateProfileFields({addressAr:'الرياض\nشارع الاختبار',notes:'السطر الأول\nالسطر الثاني'})).toBeNull();
  expect(validateProfileFields({vatNumber:'100000000000001'})).toBeNull(); // Gulf profile; Saudi ZATCA checks remain separate.
});

it.each([{nameAr:''},{nameAr:' '.repeat(4)},{nameAr:'س'.repeat(201)},{isActive:'true'},{revenueMode:'wrong'},{vatRate:1000}])('validates service edits as well as creation: %j',body=>expect(validateServiceFields(body)).toBeTruthy());
