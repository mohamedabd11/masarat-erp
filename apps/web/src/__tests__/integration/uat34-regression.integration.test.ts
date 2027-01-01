import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { closeTestDb, getTestDb, SKIP_IF_NO_DB, sql } from './test-db';
import { agencies, bookings, bookingLines, customers, invoices, auditLog, payments, journalEntries } from '@/lib/schema';
import { POST as record } from '@/app/api/payments/record/route';
import { POST as createBooking } from '@/app/api/bookings/create/route';
import { PATCH as finishBooking } from '@/app/api/bookings/[id]/route';
import { POST as issue } from '@/app/api/invoices/create/route';
import { GET as audit } from '@/app/api/audit-log/route';
import { GET as document } from '@/app/api/invoices/[id]/route';
vi.mock('@/lib/db', () => ({ get db() { return getTestDb(); } }));
vi.mock('@/lib/api-auth', async load => ({ ...await load<typeof import('@/lib/api-auth')>(), verifyAuth: async (req: Request) => ({uid:'uat34-operator',agencyId:a,role:req.headers.get('X-Test-Role')??'owner',permissions:null}) }));
vi.mock('@/lib/feature-access', () => ({requireFeature:vi.fn().mockResolvedValue(undefined)}));
let a:string,b:string,id:string;
const req=(body?:object,role='owner',query='')=>new Request('http://localhost/api'+query,{method:body?'POST':'GET',headers:{'X-Test-Role':role},body:body?JSON.stringify(body):undefined});
const collect=(amount=400,key='uat34-collect')=>record(req({invoiceId:id,amountHalalas:amount,paymentMethod:'cash',reference:key === 'over' ? 'UAT34-OVER' : 'UAT34-REFERENCE',idempotencyKey:key},'accountant'));
const customerBooking=(extra:object={})=>createBooking(req({type:'hotel',customerName:'عميل اختبار جديد',customerPhone:'0501234434',customerRegistration:'register',pricing:{revenueModel:'principal',totalCost:0,totalAmount:1000},...extra}));
describe.skipIf(SKIP_IF_NO_DB)('UAT-34 reported financial and operational regressions',()=>{
 beforeEach(async()=>{a='uat34-'+crypto.randomUUID();b=a+'-foreign';id=a+'-invoice';await getTestDb().insert(agencies).values([{id:a,nameAr:'اصطناعية أ'},{id:b,nameAr:'اصطناعية ب'}]);await getTestDb().insert(invoices).values({id,agencyId:a,invoiceNumber:'INV-UAT34',issueDate:'2026-12-28',type:'388',totalHalalas:1000,subtotalHalalas:1000});});
 afterEach(async()=>{await sql(`DELETE FROM agencies WHERE id IN ('${a}','${b}')`);});afterAll(closeTestDb);
 it('records exactly one actor/amount/voucher audit for a replayed collection; rejects overpayment without a success audit',async()=>{
  const first=await collect();expect(first.status,JSON.stringify(await first.clone().json())).toBe(200);const body=await first.json();expect((await collect()).status).toBe(200);expect((await collect(1001,'over')).status).toBe(400);
  const rows=await getTestDb().select().from(auditLog).where(eq(auditLog.agencyId,a));expect(rows).toHaveLength(1);expect(rows[0]).toMatchObject({userId:'uat34-operator',resource:'payment',action:'create',resourceId:body.paymentId,after:expect.objectContaining({amountHalalas:400,invoiceNumber:'INV-UAT34',voucherNumber:body.receiptNumber,reference:'UAT34-REFERENCE'})});
  for(const role of ['owner','accountant'])for(const q of [body.receiptNumber,'INV-UAT34','UAT34-REFERENCE']){const r=await audit(req(undefined,role,'?q='+encodeURIComponent(q)));expect(r.status).toBe(200);expect((await r.json()).auditLog).toHaveLength(1);}
  const r=await audit(req(undefined,'accountant','?resource=receipt_voucher'));expect((await r.json()).auditLog).toHaveLength(1);
 });
 it('rolls back collection and journal when its audit insert fails',async()=>{
  const name='uat34_fail_'+a.replace(/\W/g,'');await sql(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.agency_id='${a}' THEN RAISE EXCEPTION 'synthetic audit failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER ${name} BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION ${name}()`);
  try{expect((await collect()).status).toBe(500);expect(await getTestDb().select().from(payments).where(eq(payments.agencyId,a))).toHaveLength(0);expect(await getTestDb().select().from(journalEntries).where(eq(journalEntries.agencyId,a))).toHaveLength(0);expect((await getTestDb().select().from(invoices).where(eq(invoices.id,id)))[0]!.paidHalalas).toBe(0);}finally{await sql(`DROP TRIGGER ${name} ON audit_log; DROP FUNCTION ${name}()`);}
 });
 it('registers and links a new customer atomically, rejects duplicate contact and leaves the original customer unchanged',async()=>{
  const r=await customerBooking();expect(r.status,JSON.stringify(await r.clone().json())).toBe(200);const {bookingId}=await r.json();const [booking]=await getTestDb().select().from(bookings).where(eq(bookings.id,bookingId));expect(booking!.customerId).toBeTruthy();const rows=await getTestDb().select().from(customers).where(eq(customers.agencyId,a));expect(rows).toHaveLength(1);expect(rows[0]!.id).toBe(booking!.customerId);expect((await customerBooking()).status).toBe(409);expect(await getTestDb().select().from(customers).where(eq(customers.agencyId,a))).toEqual(rows);
 });
 it('supports an explicit unregistered booking and rejects a foreign customer without creating a booking',async()=>{
  const r=await customerBooking({customerRegistration:'unregistered'});expect(r.status).toBe(200);expect(await getTestDb().select().from(customers).where(eq(customers.agencyId,a))).toHaveLength(0);await getTestDb().insert(customers).values({id:b,agencyId:b,nameAr:'خاص'});expect((await customerBooking({customerId:b})).status).toBe(404);expect(await getTestDb().select().from(bookings).where(eq(bookings.agencyId,a))).toHaveLength(1);
 });
 it('keeps billing independent of delivery, then completes active lines only after explicit operator completion',async()=>{
  const r=await customerBooking();expect(r.status).toBe(200);const {bookingId}=await r.json();const issued=await issue(req({bookingId}));expect(issued.status,JSON.stringify(await issued.clone().json())).toBe(200);expect((await getTestDb().select().from(bookings).where(eq(bookings.id,bookingId)))[0]!.status).toBe('confirmed');expect((await getTestDb().select().from(bookingLines).where(eq(bookingLines.bookingId,bookingId)))[0]!.operationalStatus).toBe('pending');
  expect((await finishBooking(req({status:'completed',details:{attempt:'locked'}}),{params:{id:bookingId}})).status).toBe(422);expect((await getTestDb().select().from(bookingLines).where(eq(bookingLines.bookingId,bookingId)))[0]!.operationalStatus).toBe('pending');
  expect((await finishBooking(req({status:'completed'}),{params:{id:bookingId}})).status).toBe(200);expect((await getTestDb().select().from(bookingLines).where(eq(bookingLines.bookingId,bookingId)))[0]!.operationalStatus).toBe('completed');
 });
 it('resolves the original commercial credit-note number inside its own agency only',async()=>{
  await getTestDb().insert(invoices).values([{id:a+'-note',agencyId:a,type:'381',invoiceNumber:'CN-UAT34',issueDate:'2026-12-28',originalInvoiceId:id,notes:'سبب موجه للعميل'},{id:b+'-original',agencyId:b,invoiceNumber:'FOREIGN-PRIVATE',issueDate:'2026-12-28'},{id:a+'-bad-note',agencyId:a,type:'381',invoiceNumber:'CN-BAD',issueDate:'2026-12-28',originalInvoiceId:b+'-original'}]);
  const good=await document(req(),{params:{id:a+'-note'}});expect((await good.json()).invoice).toMatchObject({originalInvoiceNumber:'INV-UAT34',notes:'سبب موجه للعميل'});const bad=await document(req(),{params:{id:a+'-bad-note'}});expect((await bad.json()).invoice.originalInvoiceNumber).toBeNull();
 });
});
