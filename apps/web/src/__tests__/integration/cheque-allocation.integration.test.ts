import { POST as credit } from '@/app/api/invoices/credit-note/route';
import { POST as spend } from '@/app/api/supplier-payments/create/route';
import { POST as reconcile } from '@/app/api/banking/reconcile/route';
import { GET as customer } from '@/app/api/customers/[id]/route';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { getTestDb, closeTestDb, SKIP_IF_NO_DB, sql } from './test-db';
import { agencies, bankAccounts, bankTransactions, bookings, chartOfAccounts, cheques, customers, invoices,
  receiptVouchers, suppliers, supplierPayments } from '@/lib/schema';
import { POST as issue, GET as list } from '@/app/api/cheques/route';
import { PATCH as change } from '@/app/api/cheques/[id]/route';
import { POST as transact } from '@/app/api/banking/transactions/route';
import { GET as ar } from '@/app/api/reports/aging/route';
import { GET as ap } from '@/app/api/reports/supplier-aging/route';
import { POST as receipt } from '@/app/api/receipts/create/route';
import { POST as undoReceipt } from '@/app/api/receipts/[id]/reverse/route';
import { POST as undoPayment } from '@/app/api/supplier-payments/reverse/route';
import * as counters from '@/lib/invoice-counter';

let agencyId:string, bank:string, customerId:string, invoiceId:string, supplierId:string, role:string;
vi.mock('@/lib/db', () => ({ get db() { return getTestDb(); } }));
vi.mock('@/lib/api-auth', async load => ({
  ...await load<typeof import('@/lib/api-auth')>(),
  verifyAuth: async () => ({ uid:'test',agencyId,role,permissions:['cheques'] }),
}));
const today=new Date().toISOString().slice(0,10);
const req=(o:object)=>new Request('http://localhost/api',{method:'POST',body:JSON.stringify(o)});
async function ok(p:Promise<Response>){
  const response=await p, data=await response.json();
  expect(response.status,JSON.stringify(data)).toBe(200);
  return data;
}
const send=(type='incoming',extra={})=>issue(req({type,bankAccountId:bank,bankName:'Bank',chequeNumber:'C1',
  issueDate:today,amountHalalas:3500,...(type==='incoming'?{invoiceId,customerId}:{supplierId}),...extra}));
const transition=(id:string,status:string)=>change(req({status}),{params:{id}});
const balance=async()=> (await getTestDb().select().from(bankAccounts).where(eq(bankAccounts.id,bank)))[0]!.currentBalanceHalalas;
const invoice=async()=> (await getTestDb().select().from(invoices).where(eq(invoices.id,invoiceId)))[0]!;
const paid=async()=> (await getTestDb().select().from(bookings).where(eq(bookings.id,agencyId)))[0]!.paidHalalas;
const due=async()=> (await getTestDb().select().from(suppliers).where(eq(suppliers.id,supplierId)))[0]!.balanceHalalas;
const withdraw=(amountHalalas:number)=>transact(req({type:'withdrawal',bankAccountId:bank,amountHalalas,date:today}));
async function match(){
  for(const endpoint of [ar,ap]) expect((await ok(endpoint(new Request('http://localhost/api')))).reconciliation)
    .toMatchObject({difference:0,reconciled:true});
}
describe.skipIf(SKIP_IF_NO_DB)('allocated cheques and available funds',()=>{
  beforeEach(async()=>{
    role='owner'; agencyId='cq-'+crypto.randomUUID();bank=agencyId+'b';
    customerId=agencyId+'c';invoiceId=agencyId+'i';supplierId=agencyId+'s';
    const db=getTestDb();
    await db.insert(agencies).values({id:agencyId,nameAr:'وكالة'});
    await db.insert(customers).values({agencyId,id:customerId,nameAr:'عميل'});
    await db.insert(suppliers).values({agencyId,id:supplierId,nameAr:'مورد',balanceHalalas:10000});
    await db.insert(bookings).values({agencyId,id:agencyId,customerId,bookingNumber:'B',serviceType:'other',totalPriceHalalas:10000});
    await db.insert(invoices).values({agencyId,id:invoiceId,customerId,bookingId:agencyId,invoiceNumber:'INV1',
      buyerNameAr:'عميل',issueDate:today,type:'388',totalHalalas:10000,subtotalHalalas:10000});
    for(const code of ['1120','2000','1110']) await db.insert(chartOfAccounts).values({
      agencyId,id:agencyId+code,code,nameAr:code,type:code==='2000'?'liability':'asset',openingBalanceHalalas:10000});
    await db.insert(bankAccounts).values({agencyId,id:bank,nameAr:'Bank',type:'bank',openingBalanceHalalas:10000,currentBalanceHalalas:10000});
  });
  afterEach(async()=>{
    vi.restoreAllMocks();
    for(const t of ['cheques','bank_transactions','bank_accounts','receipt_vouchers','supplier_payments','payments',
      'invoices','bookings','customers','suppliers','journal_lines','journal_entries','chart_of_accounts',
      'agency_counters','audit_log','idempotency_keys','accounting_periods']) {
      await sql("DELETE FROM "+t+" WHERE agency_id='"+agencyId+"'");
    }
    await sql("DELETE FROM agencies WHERE id='"+agencyId+"'");
  });
  afterAll(closeTestDb);

  it('returns only open targets and binds the invoice to the actual customer',async()=>{
    const read=(direction:string)=>ok(list(new Request('http://localhost/api?targets='+direction)));
    expect((await read('incoming')).targets).toEqual([expect.objectContaining({id:invoiceId,customerId,amount:10000})]);
    expect((await read('outgoing')).targets).toEqual([expect.objectContaining({id:supplierId,amount:10000})]);
    await ok(send('incoming',{amountHalalas:10000,payerName:'wrong'}));
    expect((await read('incoming')).targets).toEqual([]);
    expect((await invoice()).status).toBe('paid');
    await match();
  });
  it('clears a partial collection once without collecting the invoice again',async()=>{
    await match();
    const {id}=await ok(send());
    expect(await invoice()).toMatchObject({paidHalalas:3500,status:'partial'});
    expect(await paid()).toBe(3500);
    expect(await balance()).toBe(10000);
    await match();
    const [v]=await getTestDb().select().from(receiptVouchers).where(eq(receiptVouchers.agencyId,agencyId));
    expect(v).toMatchObject({invoiceId,customerId,amountHalalas:3500});
    expect((await undoReceipt(req({}),{params:{id:v!.id}})).status).toBe(409);
    await ok(transition(id,'cleared'));
    expect(await balance()).toBe(13500);
    expect(await paid()).toBe(3500);
    expect((await transition(id,'bounced')).status).toBe(422);
    await match();
  });
  for(const status of ['bounced','cancelled']) {
    it('restores invoice and booking on '+status,async()=>{
      const {id}=await ok(send('incoming',{amountHalalas:10000}));
      expect(await paid()).toBe(10000);
      await ok(transition(id,status));
      expect(await invoice()).toMatchObject({paidHalalas:0,status:'issued'});
      expect(await paid()).toBe(0);
      expect(await balance()).toBe(10000);
      await match();
    });
    it('restores supplier, voucher and bank once on '+status,async()=>{
      const {id}=await ok(send('outgoing'));
      expect([await due(),await balance()]).toEqual([6500,6500]);
      await match();
      const [v]=await getTestDb().select().from(supplierPayments).where(eq(supplierPayments.agencyId,agencyId));
      expect((await undoPayment(req({supplierPaymentId:v!.id}))).status).toBe(409);
      const both=await Promise.all([transition(id,status),transition(id,status)]);
      expect(both.map(r=>r.status).sort()).toEqual([200,422]);
      expect([await due(),await balance()]).toEqual([10000,10000]);
      await match();
    });
  }
  it('confirms an outgoing cheque without paying twice',async()=>{
    const {id}=await ok(send('outgoing',{amountHalalas:10000}));
    await ok(transition(id,'cleared'));
    expect([await due(),await balance()]).toEqual([0,0]);
    await match();
  });
  it('rejects missing or mismatched targets and excessive amounts atomically',async()=>{
    for(const [type,extras] of [
      ['incoming',{invoiceId:undefined,payerName:'عميل'}],['incoming',{customerId:'wrong'}],
      ['incoming',{invoiceId:'missing'}],['outgoing',{supplierId:undefined}],['outgoing',{supplierId:'missing'}],
      ['outgoing',{amountHalalas:10001}],['incoming',{amountHalalas:10001}],['incoming',{supplierId}],
    ] as const) expect([400,404,409,422]).toContain((await send(type,extras)).status);
    expect(await getTestDb().select().from(cheques).where(eq(cheques.agencyId,agencyId))).toHaveLength(0);
    await match();
  });
  it('serializes invoice collection with a competing receipt',async()=>{
    const results=await Promise.all([send('incoming',{amountHalalas:7500}),receipt(req({invoiceId,customerNameAr:'عميل',
      amountHalalas:7500,paymentMethod:'bank_transfer',bankAccountId:bank,idempotencyKey:crypto.randomUUID()}))]);
    expect(results.filter(r=>r.ok)).toHaveLength(1);
    expect((await invoice()).paidHalalas).toBe(7500);
    expect(await paid()).toBe(7500);
    await match();
  });
  it('serializes two different outgoing cheques against one supplier',async()=>{
    await getTestDb().update(bankAccounts).set({currentBalanceHalalas:20000}).where(eq(bankAccounts.id,bank));
    const both=await Promise.all(['1','2'].map(chequeNumber=>send('outgoing',{chequeNumber,amountHalalas:7500})));
    expect(both.map(r=>r.status).sort()).toEqual([200,422]);
    expect([await due(),await balance()]).toEqual([2500,12500]);
    await match();
  });
  it('rejects direct cancellation by a role that cannot reverse vouchers',async()=>{
    const {id}=await ok(send());
    role='accountant';
    expect((await transition(id,'cancelled')).status).toBe(403);
    expect(await paid()).toBe(3500);
  });
  it('rolls back the bank movement on journal number failure',async()=>{
    vi.spyOn(counters,'getNextJournalNumber').mockRejectedValueOnce(new Error('simulated counter failure'));
    expect((await send('outgoing')).status).toBe(500);
    expect([await due(),await balance()]).toEqual([10000,10000]);
    await ok(send('outgoing'));
    expect([await due(),await balance()]).toEqual([6500,6500]);
    await match();
  });
  it('rolls back an incoming allocation when the journal counter fails',async()=>{
    vi.spyOn(counters,'getNextJournalNumber').mockRejectedValueOnce(new Error('simulated counter failure'));
    expect((await send()).status).toBe(500);
    expect(await paid()).toBe(0);
    expect((await invoice()).paidHalalas).toBe(0);
    expect(await getTestDb().select().from(receiptVouchers).where(eq(receiptVouchers.agencyId,agencyId))).toHaveLength(0);
    expect(await getTestDb().select().from(supplierPayments).where(eq(supplierPayments.agencyId,agencyId))).toHaveLength(0);
    await match();
  });
  it('rejects an unfunded cheque without reducing the debt',async()=>{
    await ok(withdraw(9000));
    expect((await send('outgoing')).status).toBe(422);
    expect([await due(),await balance()]).toEqual([10000,1000]);
  });
  it('does not allow concurrent withdrawals to overdraw the bank',async()=>{
    const both=await Promise.all([withdraw(7000),withdraw(7000)]);
    expect(both.map(r=>r.status).sort()).toEqual([200,422]);
    expect(await balance()).toBe(3000);
  });
  it('allows recovery deposits into an existing negative book',async()=>{
    await getTestDb().update(bankAccounts).set({currentBalanceHalalas:-2000}).where(eq(bankAccounts.id,bank));
    await ok(transact(req({bankAccountId:bank,type:'deposit',amountHalalas:1000,date:today})));
    expect(await balance()).toBe(-1000);
    expect((await withdraw(1)).status).toBe(422);
  });
  it('rejects a second supplier-cheque entry through the ordinary voucher endpoint',async()=>{
    expect((await spend(req({paymentMethod:'check',expenseCategory:'supplier',supplierId,
      payeeName:'مورد',amountHalalas:3500,bankAccountId:bank}))).status).toBe(422);
    expect([await balance(),await due()]).toEqual([10000,10000]);
  });
  it('requires underlying section grants to read or settle balances',async()=>{
    role='accountant';
    expect((await list(new Request('http://localhost/api?targets=incoming'))).status).toBe(403);
    expect((await send('outgoing')).status).toBe(403);
    expect(await balance()).toBe(10000);
  });
  it('excludes a real second agency from selectors and allocation',async()=>{
    const other=agencyId+'other',db=getTestDb();
    await db.insert(agencies).values({id:other,nameAr:'ثانية'});
    try {
      await db.insert(customers).values({agencyId:other,id:other,nameAr:'عميل'});
      await db.insert(invoices).values({agencyId:other,id:other,customerId:other,invoiceNumber:'INV2',
        issueDate:today,type:'388',totalHalalas:10000});
      await db.insert(suppliers).values({agencyId:other,id:other,nameAr:'مورد',balanceHalalas:10000});
      expect((await send('incoming',{invoiceId:other,customerId:other})).status).toBe(404);
      expect((await send('outgoing',{supplierId:other})).status).toBe(422);
      for(const type of ['incoming','outgoing']){
        const {targets}=await ok(list(new Request('http://localhost/api?targets='+type)));
        expect(targets.map((row:{id:string})=>row.id)).toEqual([type==='incoming'?invoiceId:supplierId]);
      }
      expect(await balance()).toBe(10000);
      await match();
    } finally {
      for (const t of ['invoices','customers','suppliers']) await sql("DELETE FROM "+t+" WHERE agency_id='"+other+"'");
      await sql("DELETE FROM agencies WHERE id='"+other+"'");
    }
  });
  it('restores AR and releases only the surplus deposit after an intervening credit',async()=>{
    const {id}=await ok(send('incoming',{amountHalalas:8500}));
    const statement=async()=> (await ok(customer(new Request('http://localhost/api'),{params:{id:customerId}}))).statement;
    expect(await statement()).toMatchObject({totalPaid:8500,outstanding:1500});
    await ok(credit(req({originalInvoiceId:invoiceId,reason:'تعديل',subtotalHalalas:3000,idempotencyKey:crypto.randomUUID()})));
    const deposits=async()=> (await ok(ar(new Request('http://localhost/api')))).deposits;
    expect(await deposits()).toMatchObject({surplusHalalas:1500,reconciled:true});
    await ok(transition(id,'bounced'));
    await match();
    expect(await statement()).toMatchObject({totalPaid:0,outstanding:7000});
    expect(await deposits()).toMatchObject({surplusHalalas:0,reconciled:true});
  });
  it('keeps a historic cheque with no voucher independent of current debts',async()=>{
    await getTestDb().insert(cheques).values({agencyId,id:agencyId,chequeNumber:'old',amountHalalas:500,
      bankAccountId:bank,type:'incoming',issueDate:today,payerName:'عميل'});
    await ok(transition(agencyId,'cleared'));
    expect(await balance()).toBe(10500);
    expect(await paid()).toBe(0);
  });
  it('refuses a reconciliation that would turn the balance negative',async()=>{
    await ok(withdraw(9000));
    const [row]=await getTestDb().select().from(bankTransactions).where(eq(bankTransactions.agencyId,agencyId));
    expect((await reconcile(req({bankAccountId:bank,statementDate:today,transactionIds:[row!.id],
      statementBalanceHalalas:-1}))).status).toBe(422);
    expect(await balance()).toBe(1000);
    const [after]=await getTestDb().select().from(bankTransactions).where(eq(bankTransactions.agencyId,agencyId));
    expect(after!.isReconciled).toBe(false);
  });
});
