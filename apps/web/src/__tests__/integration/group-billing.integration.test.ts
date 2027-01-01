import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { getTestDb, closeTestDb, SKIP_IF_NO_DB, sql } from './test-db';
import { agencies, customers, groupTrips, groupTripMembers, invoices, bookingLines, bankAccounts, bookings, journalEntries, journalLines } from '@/lib/schema';
import { POST as createGroup } from '@/app/api/group-trips/route';
import { PATCH as editGroup } from '@/app/api/group-trips/[id]/route';
import { GET as members } from '@/app/api/group-trips/[id]/members/route';
import { POST as bind } from '@/app/api/group-trips/[id]/members/[memberId]/billing/route';
import { PATCH as editMember, DELETE as removeMember } from '@/app/api/group-trips/[id]/members/[memberId]/route';
import { POST as bulk } from '@/app/api/group-trips/[id]/members/bulk-update/route';
import { POST as issue } from '@/app/api/invoices/create/route';
import { POST as pay } from '@/app/api/payments/record/route';
import { POST as creditNote } from '@/app/api/invoices/credit-note/route';
import { POST as refundCredit } from '@/app/api/invoices/[id]/refund-credit/route';
import { POST as refund } from '@/app/api/refunds/process/route';
import { groupPriceAmounts } from '@/lib/group-pricing';
vi.mock('@/lib/db', () => ({ get db() { return getTestDb(); } }));
vi.mock('@/lib/api-auth', async original => ({ ...await original<typeof import('@/lib/api-auth')>(), verifyAuth: async (req: Request) => ({ uid: 'group-test', agencyId: req.headers.get('x-agency') ?? agencyId, role: req.headers.get('x-role') ?? 'owner', permissions: null, enabledModules: req.headers.get('x-accounting') === 'off' ? ['bookings'] : null }) }));
vi.mock('@/lib/zatca-einvoice', async original => ({ ...await original<typeof import('@/lib/zatca-einvoice')>(), submitInvoiceToZatca: vi.fn().mockResolvedValue({ status: 'skipped' }) }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn().mockResolvedValue({ success: true }), getClientIp: () => '127.0.0.1', rateLimitHeaders: () => ({}) }));
const agencyId = 'group-' + crypto.randomUUID(), other = agencyId + '-other', customerId = agencyId + '-customer', bank = agencyId + '-bank';
function req(body?: object, headers = {}) { return new Request('http://localhost/api', { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify({ idempotencyKey: crypto.randomUUID(), ...body }) }); }
async function ok(p: Promise<Response>, status = 200) { const r = await p, d = await r.json(); expect(r.status, JSON.stringify(d)).toBe(status); return d; }
async function seed(includes: boolean | null, targetAgency = agencyId) {
  const id = crypto.randomUUID(), memberId = crypto.randomUUID();
  await getTestDb().insert(groupTrips).values({ id, agencyId: targetAgency, name: 'مجموعة اختبار', pricePerPersonHalalas: 24000, priceIncludesVat: includes, status: 'open', serviceType: 'umrah' });
  await getTestDb().insert(groupTripMembers).values({ id: memberId, agencyId: targetAgency, groupTripId: id, nameAr: 'عضو' });
  return { params: { id, memberId } };
}
const link = (ctx: Awaited<ReturnType<typeof seed>>, total: number, headers = {}, customer = customerId) => bind(req({ customerId: customer, expectedTotalHalalas: total }, headers), ctx);
const read = async (ctx: Awaited<ReturnType<typeof seed>>, headers = {}) => (await ok(members(req(undefined, headers), ctx))).members[0];
beforeAll(async () => {
  if (SKIP_IF_NO_DB) return;
  await getTestDb().insert(agencies).values([{ id: agencyId, nameAr: 'اختبار', isVatRegistered: true, vatRate: 15, vatNumber: '300000000000003' }, { id: other, nameAr: 'أخرى' }]);
  await getTestDb().insert(customers).values([{ id: customerId, agencyId, nameAr: 'المشتري' }, { id: other, agencyId: other, nameAr: 'خارجي' }]);
  await getTestDb().insert(bankAccounts).values({ id: bank, agencyId, nameAr: 'البنك', type: 'bank' });
});
afterAll(async () => {
  if (SKIP_IF_NO_DB) return;
  try {
    for (const table of ['group_trip_members','group_trips','cheques','bank_transactions','bank_accounts','idempotency_keys','audit_log','receipt_vouchers','payments','invoices','bookings','journal_lines','journal_entries','agency_counters','customers']) await sql(`DELETE FROM ${table} WHERE agency_id IN ('${agencyId}','${other}')`);
    await sql(`DELETE FROM agencies WHERE id IN ('${agencyId}','${other}')`);
  } finally { await closeTestDb(); }
});
describe.skipIf(SKIP_IF_NO_DB)('explicit group pricing and canonical finance', () => {
  it('requires explicit price basis, leaving legacy prices undecided', async () => {
    for (const priceIncludesVat of [undefined,null,'true']) expect((await createGroup(req({ name:'اختبار',pricePerPersonHalalas:24000,priceIncludesVat }))).status).toBe(400);
    const created = await ok(createGroup(req({ name:'صريح',serviceType:'other',pricePerPersonHalalas:24000,priceIncludesVat:false })),201);
    expect(created.trip.priceIncludesVat).toBe(false);
    const ctx = await seed(null);
    expect((await read(ctx)).billing.totalHalalas).toBeNull();
    expect((await link(ctx,24000)).status).toBe(422);
    // PATCH routes do not accept an operation key as a group field.
    await ok(editGroup(new Request('http://localhost/api',{method:'PATCH',body:JSON.stringify({priceIncludesVat:true})}),ctx));
    expect((await read(ctx)).billing.totalHalalas).toBe(24000);
  });
  it.each([[true,20870,3130,24000],[false,24000,3600,27600]] as const)('carries basis %s through invoice, journal, partial/full collection and refund', async (inclusive,net,vat,total) => {
    const ctx = await seed(inclusive), bound = await ok(link(ctx,total));
    const sale = await ok(issue(req({bookingId:bound.bookingId}))), invoiceId = sale.invoiceId;
    const [invoice] = await getTestDb().select().from(invoices).where(eq(invoices.id,invoiceId));
    expect(invoice).toMatchObject({totalHalalas:total,subtotalHalalas:net,vatHalalas:vat});
    const lines = await getTestDb().select().from(journalLines).where(eq(journalLines.entryId,invoice!.journalEntryId!));
    expect(lines.reduce((s,l)=>s+l.debitHalalas,0)).toBe(total);
    expect(lines.reduce((s,l)=>s+l.creditHalalas,0)).toBe(total);
    expect(lines.find(l=>l.accountCode==='2200')?.creditHalalas).toBe(vat);
    await ok(pay(req({invoiceId,bookingId:bound.bookingId,amountHalalas:10000,paymentMethod:'bank_transfer',bankAccountId:bank})));
    expect((await read(ctx)).billing).toMatchObject({invoiceId,paidHalalas:10000,dueHalalas:total-10000});
    await ok(pay(req({invoiceId,amountHalalas:total-10000,paymentMethod:'bank_transfer',bankAccountId:bank})));
    expect((await read(ctx)).billing).toMatchObject({paidHalalas:total,dueHalalas:0});
    await ok(editGroup(new Request('http://localhost/api',{method:'PATCH',body:JSON.stringify({pricePerPersonHalalas:90000,priceIncludesVat:!inclusive})}),ctx));
    expect((await read(ctx)).billing.totalHalalas).toBe(total);
    await ok(refund(req({bookingId:bound.bookingId,originalInvoiceId:invoiceId,refundAmountHalalas:total,cancellationFeeHalalas:0,reason:'استرداد اختبار',bankAccountId:bank})));
    const [credited] = await getTestDb().select().from(invoices).where(eq(invoices.originalInvoiceId,invoiceId));
    expect(credited).toMatchObject({totalHalalas:total,vatHalalas:vat});
    expect((await read(ctx)).billing).toMatchObject({paidHalalas:0,dueHalalas:0,refundableCreditHalalas:0});
  });
  it('defers future general group travel revenue and cancels the membership only after the last refund', async () => {
    const ctx = await seed(false);
    await getTestDb().update(groupTrips).set({ serviceType: 'other', departureDate: '2099-12-24', capacity: 2 })
      .where(eq(groupTrips.id, ctx.params.id));
    const { bookingId } = await ok(link(ctx, 27600));
    const { invoiceId } = await ok(issue(req({ bookingId })));
    const [booking] = await getTestDb().select().from(bookings).where(eq(bookings.id, bookingId));
    expect(booking?.serviceType).toBe('group_trip');
    const [invoice] = await getTestDb().select().from(invoices).where(eq(invoices.id, invoiceId));
    expect(invoice?.deferredUntil).toBe('2099-12-24');
    const [journal] = await getTestDb().select().from(journalEntries).where(eq(journalEntries.sourceId, invoiceId));
    expect(journal).toMatchObject({ serviceType: 'group_trip' });
    expect(journal?.descriptionAr).toContain('رحلة مجموعة');
    const lines = await getTestDb().select().from(journalLines).where(eq(journalLines.entryId, journal!.id));
    expect(lines.find(line => line.accountCode === '3201')?.creditHalalas).toBe(24000);

    const changeMember = (status: string) => editMember(new Request('http://localhost/api', {
      method: 'PATCH', body: JSON.stringify({ status }),
    }), ctx);
    await ok(pay(req({ invoiceId, amountHalalas: 27600, paymentMethod: 'bank_transfer', bankAccountId: bank })));
    await ok(creditNote(req({ originalInvoiceId: invoiceId, creditAmountHalalas: 27600, expectedCancelledHalalas: 0, reason: 'Complete group credit' })));
    const returnCredit = (amountHalalas: number, expectedCreditHalalas: number) => refundCredit(
      req({ amountHalalas, expectedCreditHalalas, method: 'bank_transfer', bankAccountId: bank, reason: 'Group refund' }),
      { params: { id: invoiceId } },
    );
    await ok(returnCredit(7000, 27600));
    expect((await changeMember('cancelled')).status).toBe(422);
    expect((await read(ctx)).status).toBe('registered');
    await ok(returnCredit(20600, 20600));

    const before = await getTestDb().select().from(journalEntries).where(eq(journalEntries.agencyId, agencyId));
    await ok(changeMember('cancelled'));
    await ok(changeMember('cancelled'));
    expect((await read(ctx)).status).toBe('cancelled');
    expect((await getTestDb().select().from(bookings).where(eq(bookings.id, bookingId)))[0]?.status).toBe('cancelled');
    expect((await getTestDb().select().from(journalEntries).where(eq(journalEntries.agencyId, agencyId)))).toHaveLength(before.length);
    expect((await changeMember('registered')).status).toBe(422);
  });
  it('serializes binding, freezes buyer and rejects destructive changes and financial disclosure', async () => {
    const ctx=await seed(false), responses=await Promise.all([link(ctx,27600),link(ctx,27600)]);
    const first=await ok(Promise.resolve(responses[0]!));
    expect(await ok(Promise.resolve(responses[1]!))).toEqual(first);
    expect((await link(ctx,27601)).status).toBe(409);
    expect((await link(ctx,27600,{},other)).status).toBe(409);
    expect((await editMember(req({bookingId:'forged'}),ctx)).status).toBe(400);
    expect((await editMember(new Request('http://localhost/api',{method:'PATCH',body:JSON.stringify({status:'cancelled'})}),ctx)).status).toBe(422);
    expect((await removeMember(req(),ctx)).status).toBe(422);
    expect((await bulk(req({memberIds:[ctx.params.memberId],status:'cancelled'}),ctx)).status).toBe(422);
    const agent=await read(ctx,{'x-role':'agent'});
    expect(agent.hasBillingDocument).toBe(true);
    for(const key of ['billing','bookingId','enteredPriceHalalas','priceIncludesVatSnapshot']) expect(agent).not.toHaveProperty(key);
  });
  it('rejects cross-agency binding, foreign buyers, nonfinancial roles and stale totals', async () => {
    const ctx=await seed(false);
    expect((await link(ctx,27600,{'x-role':'agent'})).status).toBe(403);
    expect((await link(ctx,27600,{'x-accounting':'off'})).status).toBe(403);
    expect(await read(ctx,{'x-accounting':'off'})).not.toHaveProperty('billing');
    expect((await link(ctx,27600,{'x-agency':other})).status).toBe(404);
    expect((await link(ctx,27600,{},other)).status).toBe(422);
    expect((await link(ctx,24000)).status).toBe(409);
    expect((await members(req(undefined,{'x-agency':other}),ctx)).status).toBe(404);
    expect((await read(ctx)).billing.bookingId).toBeNull();
  });
  it('issues a zero-VAT commercial member invoice for an unregistered agency',async()=>{
    const ctx=await seed(false,other), bound=await ok(link(ctx,24000,{'x-agency':other},other));
    const issued=await ok(issue(req({bookingId:bound.bookingId},{'x-agency':other})));
    const [invoice]=await getTestDb().select().from(invoices).where(eq(invoices.id,issued.invoiceId));
    expect(invoice).toMatchObject({totalHalalas:24000,subtotalHalalas:24000,vatHalalas:0});
  });
  it('rejects invalid and unsafe price totals at creation',async()=>{
    for(const pricePerPersonHalalas of [-1,0.5,Number.MAX_SAFE_INTEGER]) expect((await createGroup(req({name:'سعر غير صالح',pricePerPersonHalalas,priceIncludesVat:false}))).status).toBe(400);
  });
  it('rejects tampered group VAT without weakening the ordinary line validator', async () => {
    const ctx=await seed(true), bound=await ok(link(ctx,24000));
    await getTestDb().update(bookingLines).set({vatHalalas:3131}).where(and(eq(bookingLines.agencyId,agencyId),eq(bookingLines.bookingId,bound.bookingId)));
    expect((await issue(req({bookingId:bound.bookingId}))).status).toBe(422);
    await getTestDb().update(bookingLines).set({vatHalalas:3130,vatCategory:'O',vatRateBps:0}).where(and(eq(bookingLines.agencyId,agencyId),eq(bookingLines.bookingId,bound.bookingId)));
    expect((await issue(req({bookingId:bound.bookingId}))).status).toBe(422);
  });
});
describe('group price rounding',()=>{
  it('fixes inclusive gross, adds exclusive VAT and handles unregistered agencies and overflow',()=>{
    expect(groupPriceAmounts(24000,true,true,15)).toMatchObject({net:20870,vat:3130,total:24000});
    expect(groupPriceAmounts(24000,false,true,15)).toMatchObject({net:24000,vat:3600,total:27600});
    expect(groupPriceAmounts(24000,false,false,15)).toMatchObject({net:24000,vat:0,total:24000});
    expect(()=>groupPriceAmounts(Number.MAX_SAFE_INTEGER,false,true,15)).toThrow();
    expect(()=>groupPriceAmounts(-1,true,true,15)).toThrow();
  });
});
