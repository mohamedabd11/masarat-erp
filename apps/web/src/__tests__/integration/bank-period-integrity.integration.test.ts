import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, sql as query } from 'drizzle-orm';
import { getTestDb, closeTestDb, SKIP_IF_NO_DB, sql } from './test-db';
import { exchangeRates, agencies, accountingPeriods, bankAccounts, bankTransactions, invoices, journalEntries, bookings, bookingLines } from '@/lib/schema';
import { POST as createAccount } from '@/app/api/banking/accounts/route';
import { DELETE as removeAccount } from '@/app/api/banking/accounts/[id]/route';
import { POST as revalue } from '@/app/api/accounting/fx-revaluation/route';
import { POST as postBank } from '@/app/api/banking/transactions/route';
import { POST as reconcile } from '@/app/api/banking/reconcile/route';
import { POST as period } from '@/app/api/accounting/periods/route';
import { POST as receipt } from '@/app/api/receipts/create/route';
import { POST as issue } from '@/app/api/invoices/create/route';
import { GET as vat } from '@/app/api/reports/vat-return/route';
import { GET as sheet } from '@/app/api/reports/balance-sheet/route';
import { GET as profit } from '@/app/api/reports/pl/route';
import { POST as schedule } from '@/app/api/recurring-invoices/route';
import { POST as trigger } from '@/app/api/recurring-invoices/[id]/route';

vi.mock('@/lib/db', () => ({ get db() { return getTestDb(); } }));
vi.mock('@/lib/api-auth', async load => ({
  ...await load<typeof import('@/lib/api-auth')>(),
  verifyAuth: async () => ({ uid: 'test', agencyId, role: 'owner' }),
}));

let agencyId: string, bankAccountId: string;
const today = new Date().toISOString().slice(0, 10);
const post = (body: object) => new Request('http://localhost/api', {
  method: 'POST', body: JSON.stringify({ idempotencyKey: crypto.randomUUID(), ...body }),
});
const range = (date = today) => new Request('http://localhost/api?from=' + date + '&to=' + date + '&asOf=' + date);
const bank = (amountHalalas: number, date = today, extra = {}) =>
  postBank(post({ bankAccountId, amountHalalas, type: 'deposit', date, ...extra }));
const match = (transactionIds: string[], statementBalanceHalalas: number, statementDate = today) =>
  reconcile(post({ bankAccountId, transactionIds, statementBalanceHalalas, statementDate }));
const lock = (year: number, month: number, isLocked = true) => period(post({ year, month, isLocked }));
const balance = async () => (await getTestDb().select().from(bankAccounts).where(eq(bankAccounts.id, bankAccountId)))[0]!;
const moves = () => getTestDb().select().from(bankTransactions).where(eq(bankTransactions.bankAccountId, bankAccountId));
const journals = () => getTestDb().select().from(journalEntries).where(eq(journalEntries.agencyId, agencyId));
async function gl(code: string) {
  return (await sql(`SELECT coalesce(sum(debit_halalas-credit_halalas),0)::int n FROM journal_lines
      WHERE agency_id='${agencyId}' AND account_code='${code}'`)).rows[0].n;
}
async function ok(response: Promise<Response>) {
  const res = await response, data = await res.json();
  expect(res.status, JSON.stringify(data)).toBe(200);
  return data;
}
async function booked(category: string) {
  const id = crypto.randomUUID();
  await getTestDb().insert(bookings).values({ id, agencyId, bookingNumber: id, serviceType: 'hotel', totalPriceHalalas: 10000 });
  await getTestDb().insert(bookingLines).values({ id: id+'l', agencyId, bookingId: id, serviceType: 'hotel',
    description: 'Room', revenueModel: 'principal', vatCategory: category, vatRateBps: 0, vatHalalas: 0,
    unitPriceExclVatHalalas: 10000, totalPriceExclVatHalalas: 10000, unitCostHalalas: 0, totalCostHalalas: 0 });
  return (await ok(issue(post({ bookingId: id })))).invoiceId;
}
// Wait for the actual database lock, not an arbitrary scheduling delay.
async function blockedBy(pid: number, done = () => false) {
  for (let i = 0; i < 120; i++) {
    if (done()) return 0;
    const rows = (await sql(`select pid from pg_stat_activity where ${pid}=any(pg_blocking_pids(pid))`)).rows;
    if (rows.length) return rows[0].pid as number;
    await new Promise(r => setTimeout(r, 10));
  }
  throw new Error('expected a blocked SQL statement');
}

describe.skipIf(SKIP_IF_NO_DB)('bank and period integrity', () => {
  beforeEach(async () => {
    agencyId = 'bp-' + crypto.randomUUID();
    bankAccountId = agencyId + '-bank';
    await getTestDb().insert(agencies).values({ id: agencyId, nameAr: 'اختبار', isVatRegistered: true });
    await getTestDb().insert(bankAccounts).values({ id: bankAccountId, agencyId, nameAr: 'حساب', type: 'bank' });
  });
  afterEach(async () => {
    for (const t of ['exchange_rates','bank_transactions','bank_accounts','recurring_invoices','accounting_periods','agency_features',
      'idempotency_keys','audit_log','payments','receipt_vouchers','invoices','journal_lines','journal_entries',
      'booking_lines','bookings','agency_counters']) await sql(`DELETE FROM ${t} WHERE agency_id='${agencyId}'`);
    await sql(`DELETE FROM agencies WHERE id='${agencyId}'`);
  });
  afterAll(closeTestDb);

  it('serializes two simultaneous deposits without losing a balance update', async () => {
    let jobs!: Promise<unknown[]>;
    await getTestDb().transaction(async tx => {
      await tx.select().from(bankAccounts).where(eq(bankAccounts.id, bankAccountId)).for('update');
      const pid = (await tx.execute(query`select pg_backend_pid() pid`)).rows[0]!.pid as number;
      jobs = Promise.all([ok(bank(10000)), ok(bank(7000))]);
      await blockedBy(pid);
      await new Promise(r => setTimeout(r, 80));
    });
    await jobs;
    expect(await gl('1110')).toBe(17000);
    expect((await balance()).currentBalanceHalalas).toBe(17000);
    expect((await moves()).some(t => t.balanceAfterHalalas === 17000)).toBe(true);
  });

  for (const kind of ['bank', 'receipt']) it('waits for closing to commit before posting ' + kind, async () => {
    const [year, month] = today.split('-').map(Number) as [number,number];
    const invoiceId = kind === 'receipt' ? await booked('E') : null;
    await getTestDb().insert(accountingPeriods).values({ id: agencyId, agencyId, periodYear: year, periodMonth: month, isLocked: false });
    if (month === 12) await getTestDb().insert(accountingPeriods).values(Array.from({length:11}, (_, i) => ({
      id: agencyId+i, agencyId, periodYear: year, periodMonth: i+1, isLocked: true,
    })));
    let close!: Promise<Response>, pending!: Promise<Response>;
    await getTestDb().transaction(async tx => {
      await tx.select().from(accountingPeriods).where(eq(accountingPeriods.id, agencyId)).for('update');
      const pid = (await tx.execute(query`select pg_backend_pid() pid`)).rows[0]!.pid as number;
      close = lock(year, month);
      const closer = await blockedBy(pid);
      pending = kind === 'bank' ? bank(10000) : receipt(post({ invoiceId, paymentMethod: 'cash', amountHalalas: 10000, customerNameAr: 'اختبار' }));
      let done = false;
      void pending.then(()=>{ done = true; });
      await blockedBy(closer, () => done);
    });
    await ok(close);
    expect((await pending).status).toBe(422);
    expect(await moves()).toHaveLength(0);
    expect(await gl('1100')).toBe(0);
    if (invoiceId) expect((await getTestDb().select().from(invoices).where(eq(invoices.id, invoiceId)))[0]?.paidHalalas).toBe(0);
  });

  it('lets an in-flight bank entry finish before computing December income', async () => {
    await getTestDb().insert(accountingPeriods).values(Array.from({length:11}, (_,i)=>({
      id:agencyId+i, agencyId, periodYear:2024, periodMonth:i+1, isLocked:true,
    })));
    let pending!: Promise<Response>, close!: Promise<Response>;
    await getTestDb().transaction(async tx => {
      await tx.select().from(bankAccounts).where(eq(bankAccounts.id, bankAccountId)).for('update');
      const pid = (await tx.execute(query`select pg_backend_pid() pid`)).rows[0]!.pid as number;
      pending = bank(8000,'2024-12-31',{counterAccountCode:'4100'});
      const writer = await blockedBy(pid);
      close = lock(2024,12);
      let done = false;
      void close.then(()=>{ done = true; });
      await blockedBy(writer, () => done);
    });
    await ok(pending);
    await ok(close);
    expect(await gl('3200')).toBe(-8000);
    expect(await gl('4100')).toBe(0);
  });

  it('rejects a previously closed period with no bank side effects', async () => {
    await ok(lock(2024, 1));
    expect((await bank(100, '2024-01-03')).status).toBe(422);
    expect(await moves()).toHaveLength(0);
    expect(await journals()).toHaveLength(0);
  });
  for (const [key, extra] of [['unknown kind',{type:'other'}], ['invalid day',{date:'2025-02-29'}],
    ['self offset',{counterAccountCode:'1110'}]] as const) it('rejects ' + key, async () => {
    expect((await bank(100, today, extra)).status).toBe(400);
    expect(await moves()).toHaveLength(0);
  });
  it('cannot post to an inactive bank account', async () => {
    await getTestDb().update(bankAccounts).set({ isActive:false }).where(eq(bankAccounts.id, bankAccountId));
    expect((await bank(100)).status).toBe(422);
  });
  it('rejects a SAR-only posting to a tracked FX balance', async () => {
    await getTestDb().update(bankAccounts).set({ currency:'USD', fxBalanceMinor:0 }).where(eq(bankAccounts.id, bankAccountId));
    expect((await bank(100)).status).toBe(400);
    await ok(bank(0,today,{fxAmountMinor:100,fxRate:37500}));
    expect(await balance()).toMatchObject({currentBalanceHalalas:375, fxBalanceMinor:100});
  });

  it('prevents removal of a posted opening balance in a closed month', async () => {
    const {id} = await ok(createAccount(post({nameAr:'حساب جديد',type:'bank',openingBalanceHalalas:10000})));
    const [year,month] = today.split('-').map(Number) as [number,number];
    await getTestDb().insert(accountingPeriods).values({id:agencyId,agencyId,periodYear:year,periodMonth:month,isLocked:true});
    expect((await removeAccount(post({}),{params:{id}})).status).toBe(409);
    expect(await gl('1110')).toBe(10000);
    expect(await journals()).toHaveLength(1);
  });
  it('rejects an older statement even with previously outstanding transactions', async () => {
    await ok(bank(10000,'2024-01-01'));
    const early=(await moves())[0]!;
    await ok(bank(3000,'2024-02-01'));
    const late=(await moves()).find(t=>t.id!==early.id)!;
    await ok(match([late.id],3000,'2024-02-28'));
    expect((await match([early.id],10000,'2024-01-31')).status).toBe(409);
    expect((await balance()).currentBalanceHalalas).toBe(13000);
  });
  it('does not post stale FX adjustments after the account changes while waiting', async () => {
    await getTestDb().update(bankAccounts).set({currency:'USD',fxBalanceMinor:0}).where(eq(bankAccounts.id, bankAccountId));
    await ok(bank(0,today,{fxAmountMinor:100,fxRate:37500}));
    await getTestDb().insert(exchangeRates).values({id:agencyId,agencyId,fromCurrency:'USD',toCurrency:'SAR',rate:40000,effectiveDate:today});
    let pending!:Promise<Response>;
    await getTestDb().transaction(async tx => {
      await tx.update(bankAccounts).set({fxBalanceMinor:200,currentBalanceHalalas:750}).where(eq(bankAccounts.id,bankAccountId));
      const pid = (await tx.execute(query`select pg_backend_pid() pid`)).rows[0]!.pid as number;
      pending = revalue(post({revaluationDate:today,acknowledgeRateDates:true}));
      await blockedBy(pid);
    });
    expect((await pending).status).toBe(409);
    expect((await balance()).currentBalanceHalalas).toBe(750);
    expect(await journals()).toHaveLength(1);
    await ok(revalue(post({revaluationDate:today,acknowledgeRateDates:true})));
    expect((await balance()).currentBalanceHalalas).toBe(800);
    expect(await gl('4900')).toBe(-50);
  });
  it('keeps both pending and later deposits out of the statement difference', async () => {
    await ok(bank(10000,'2024-03-01'));
    const first = (await moves())[0]!;
    await ok(bank(3000,'2024-03-02'));
    await ok(bank(4000,'2024-04-01'));
    expect(await ok(match([first.id],10000,'2024-03-31'))).toMatchObject({discrepancyHalalas:0});
    expect((await balance()).currentBalanceHalalas).toBe(17000);
    expect(await journals()).toHaveLength(3);
    const rest = (await moves()).filter(t=> !t.isReconciled);
    expect(await ok(match(rest.map(r=>r.id),17000,'2024-04-30'))).toMatchObject({discrepancyHalalas:0});
  });
  for (const [kind, closing, code] of [['shortage',9900,'5510'],['surplus',10200,'4510']] as const)
    it('posts a bank ' + kind + ' to 1110 with a complete transaction trail', async () => {
      await ok(bank(10000));
      const id = (await moves())[0]!.id;
      await ok(match([id],closing));
      expect(await gl('1110')).toBe(closing);
      expect(await gl('1100')).toBe(0);
      expect(await gl(code)).toBe(10000-closing);
      expect((await balance()).currentBalanceHalalas).toBe(closing);
      expect((await moves()).filter(t=>t.isReconciled)).toHaveLength(2);
    });
  it('does not apply a bank statement twice under concurrent requests', async () => {
    await ok(bank(10000));
    const id = (await moves())[0]!.id;
    const res = await Promise.all([match([id],9900),match([id],9900)]);
    expect(res.map(r=>r.status).sort()).toEqual([200,409]);
    expect(await journals()).toHaveLength(2);
  });
  it('rejects a movement dated after the statement', async () => {
    await ok(bank(10000,'2024-04-01'));
    expect((await match([(await moves())[0]!.id],10000,'2024-03-31')).status).toBe(422);
    expect((await moves())[0]!.isReconciled).toBe(false);
  });
  it('supports a withdrawal and cash account without a discrepancy', async () => {
    await getTestDb().update(bankAccounts).set({type:'cash'}).where(eq(bankAccounts.id,bankAccountId));
    await ok(bank(2000));
    await ok(bank(300,today,{type:'withdrawal'}));
    await ok(match((await moves()).map(t=>t.id),1700));
    expect(await gl('1100')).toBe(1700);
    expect(await gl('1110')).toBe(0);
  });

  it('preserves the closing journal, reverses it once and recloses on corrected income', async () => {
    const date='2024-12-31';
    await ok(bank(10000,date,{counterAccountCode:'4100'}));
    await getTestDb().insert(accountingPeriods).values(Array.from({length:11}, (_,i)=>({
      id:agencyId+i, agencyId, periodYear:2024, periodMonth:i+1, isLocked:true,
    })));
    await ok(lock(2024,12));
    const original=(await journals()).find(row=>row.source==='closing')!;
    expect(await gl('3200')).toBe(-10000);
    await ok(lock(2024,12,false));
    await ok(lock(2024,12,false));
    const records=(await journals()).filter(row=>row.source==='closing');
    expect(records.map(row=>row.id)).toContain(original.id);
    expect(records.filter(row=>row.sourceId===original.id)).toHaveLength(1);
    expect(await gl('3200')).toBe(0);
    await ok(bank(2000,date,{counterAccountCode:'4100'}));
    await ok(lock(2024,12));
    await ok(lock(2024,12));
    expect(await gl('3200')).toBe(-12000);
    expect((await ok(profit(range(date)))).netIncome).toBe(12000);
    expect(await ok(sheet(range(date)))).toMatchObject({balanced:true,totalEquity:12000,netProfit:0});
  });

  it('reports explicit exempt, zero and outside-scope items separately', async () => {
    for (const category of ['E','Z','O']) await booked(category);
    expect((await ok(vat(range()))).summary).toMatchObject({exemptSales:10000,zeroRatedSales:10000,outOfScopeSales:10000,standardRatedSales:0});
  });
  it('does not classify an undocumented zero-tax invoice as exempt', async () => {
    await getTestDb().insert(invoices).values({id:agencyId,agencyId,invoiceNumber:agencyId,type:'388',
      status:'issued',issueDate:today,subtotalHalalas:5000,totalHalalas:5000});
    expect((await ok(vat(range()))).summary).toMatchObject({exemptSales:0,unclassifiedSales:5000,unclassifiedCount:1});
  });
  it('nets a classified credit note against mixed supplies', async () => {
    const item=(vatCategory:string,totalHalalas:number,vatHalalas=0)=>({vatCategory,totalHalalas,vatHalalas});
    const meta={agencyId,status:'issued',issueDate:today};
    await getTestDb().insert(invoices).values([
      {...meta,id:agencyId,invoiceNumber:agencyId,type:'388',subtotalHalalas:15000,vatHalalas:1500,totalHalalas:16500,
        items:[item('E',5000),item('S',11500,1500)]},
      {...meta,id:agencyId+'cn',invoiceNumber:agencyId+'cn',type:'381',subtotalHalalas:2000,totalHalalas:2000,items:[item('E',2000)]},
    ]);
    const report = await ok(vat(range()));
    // The fixtures have no GL entries. Invoice VAT must not overwrite the GL.
    expect(report.reconciliation).toMatchObject({outputVatFromInvoices:1500,outputVatFromGl:0,reconciled:false});
    expect(report.summary).toMatchObject({standardRatedSales:10000,exemptSales:3000,outputVat:0});
  });
  it('excludes drafts and flags inconsistent tax item totals for review', async () => {
    const meta={agencyId,type:'388',issueDate:today,subtotalHalalas:700,totalHalalas:700};
    await getTestDb().insert(invoices).values([
      {...meta,id:agencyId,invoiceNumber:agencyId,status:'issued',items:[{vatCategory:'E',totalHalalas:600,vatHalalas:0}]},
      {...meta,id:agencyId+'d',invoiceNumber:agencyId+'d',status:'draft'},
    ]);
    expect((await ok(vat(range()))).summary).toMatchObject({standardRatedSales:0,exemptSales:0,unclassifiedSales:700,unclassifiedCount:1});
  });
  it('issues one recurring invoice and ties its receivable to a posted journal', async () => {
    const {id}=await ok(schedule(post({title:'اختبار',frequency:'monthly',startDate:today,subtotalHalalas:10000})));
    const result=await ok(trigger(post({}),{params:{id}}));
    const rows=(await journals()).filter(e=>e.source==='invoice' && e.sourceId===result.invoiceId && e.isPosted);
    expect(rows).toHaveLength(1);
    expect(await gl('1120')).toBe(10000);
    expect((await trigger(post({}),{params:{id}})).status).toBe(409);
  });
});
