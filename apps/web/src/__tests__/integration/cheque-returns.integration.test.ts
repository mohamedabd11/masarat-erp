import { POST as reconcile } from '@/app/api/banking/reconcile/route';
import { POST as credit } from '@/app/api/invoices/credit-note/route';
import { GET as customer } from '@/app/api/customers/[id]/route';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { getTestDb, closeTestDb, SKIP_IF_NO_DB, sql } from './test-db';
import { agencies, bankAccounts, bankTransactions, bookings, chartOfAccounts, cheques, customers, invoices,
  receiptVouchers, suppliers, accountingPeriods, journalEntries } from '@/lib/schema';
import { POST as issue } from '@/app/api/cheques/route';
import { PATCH as change } from '@/app/api/cheques/[id]/route';
import { POST as transact } from '@/app/api/banking/transactions/route';
import { GET as ar } from '@/app/api/reports/aging/route';
import { GET as ap } from '@/app/api/reports/supplier-aging/route';
import { POST as receipt } from '@/app/api/receipts/create/route';
import { POST as undoReceipt } from '@/app/api/receipts/[id]/reverse/route';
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
const paid=async()=> (await getTestDb().select().from(bookings).where(eq(bookings.agencyId,agencyId)))
    .reduce((sum,b)=>sum+b.paidHalalas,0);
const due=async()=> (await getTestDb().select().from(suppliers).where(eq(suppliers.id,supplierId)))[0]!.balanceHalalas;
const withdraw=(amountHalalas:number)=>transact(req({type:'withdrawal',bankAccountId:bank,amountHalalas,date:today}));
async function match(){
  for(const endpoint of [ar,ap]) expect((await ok(endpoint(new Request('http://localhost/api')))).reconciliation)
    .toMatchObject({difference:0,reconciled:true});
}
describe.skipIf(SKIP_IF_NO_DB)('split allocation and returns after settlement',()=>{
  beforeEach(async()=>{
    role='owner'; agencyId='cq-'+crypto.randomUUID();bank=agencyId+'b';
    customerId=agencyId+'c';invoiceId=agencyId+'i';supplierId=agencyId+'s';
    const db=getTestDb();
    await db.insert(agencies).values({id:agencyId,nameAr:'وكالة'});
    await db.insert(customers).values({agencyId,id:customerId,nameAr:'عميل'});
    await db.insert(suppliers).values({agencyId,id:supplierId,nameAr:'مورد',balanceHalalas:10000});
    await db.insert(bookings).values({agencyId,id:agencyId,customerId,bookingNumber:'B',serviceType:'other',totalPriceHalalas:6000});
    await db.insert(bookings).values({agencyId,id:agencyId+'2',customerId,bookingNumber:'B2',serviceType:'other',totalPriceHalalas:4000});
    await db.insert(invoices).values({agencyId,id:invoiceId,customerId,bookingId:agencyId,invoiceNumber:'INV1',
      buyerNameAr:'عميل',issueDate:today,type:'388',totalHalalas:10000,subtotalHalalas:10000});
    await db.update(invoices).set({totalHalalas:6000,subtotalHalalas:6000}).where(eq(invoices.id,invoiceId));
    await db.insert(invoices).values({agencyId,id:invoiceId+'2',customerId,bookingId:agencyId+'2',invoiceNumber:'INV2',
      buyerNameAr:'عميل',issueDate:today,type:'388',totalHalalas:4000,subtotalHalalas:4000});
    for(const code of ['1120','2000','1110']) await db.insert(chartOfAccounts).values({
      agencyId,id:agencyId+code,code,nameAr:code,type:code==='2000'?'liability':'asset',openingBalanceHalalas:10000});
    await db.insert(bankAccounts).values({agencyId,id:bank,nameAr:'Bank',type:'bank',openingBalanceHalalas:10000,currentBalanceHalalas:10000});
  });
  afterEach(async()=>{
    // A timed-out hook can outlive its test. Keep cleanup bound to the
    // original fixture even if the next beforeEach has replaced agencyId.
    const cleanupAgencyId=agencyId;
    vi.restoreAllMocks();
    for(const t of ['cheques','bank_transactions','bank_accounts','receipt_vouchers','supplier_payments','payments',
      'invoices','bookings','customers','suppliers','journal_lines','journal_entries','chart_of_accounts',
      'agency_counters','audit_log','idempotency_keys','accounting_periods']) {
      await sql("DELETE FROM "+t+" WHERE agency_id='"+cleanupAgencyId+"'");
    }
    await sql("DELETE FROM agencies WHERE id='"+cleanupAgencyId+"'");
  });
  afterAll(closeTestDb);

  const parts = () => [{invoiceId,amountHalalas:2500},{invoiceId:invoiceId+'2',amountHalalas:1000}];
  const split = (extra={}) => send('incoming',{invoiceId:undefined,allocations:parts(),...extra});
  const bounce = (id:string,reason='Bank return 17')=>change(req({status:'bounced',reason}),{params:{id}});
  const vouchers = ()=> getTestDb().select().from(receiptVouchers).where(eq(receiptVouchers.agencyId,agencyId));
  const entries = ()=> getTestDb().select().from(journalEntries).where(eq(journalEntries.agencyId,agencyId));
  const checkStatus = async(id:string)=> (await getTestDb().select().from(cheques).where(eq(cheques.id,id)))[0]!.status;
  const outstanding = async()=> (await ok(customer(new Request('http://localhost/api'),{params:{id:customerId}}))).statement.outstanding;
  const net = async(code:string)=> (await sql("SELECT coalesce(sum(debit_halalas-credit_halalas),0)::int n FROM journal_lines WHERE agency_id='"+agencyId+"' AND account_code='"+code+"'")).rows[0].n;
  const cleared = async(out=false)=>{
    const {id}=await ok(send(out?'outgoing':'incoming'));
    await ok(transition(id,'cleared'));
    return id;
  };
  it('splits one cheque into two receipts with a single cheque entry',async()=>{
    await ok(split());
    const receipts=await vouchers();
    expect(receipts).toHaveLength(2);
    expect(new Set(receipts.map(r=>r.voucherNumber)).size).toBe(2);
    expect(new Set(receipts.map(r=>r.journalEntryId)).size).toBe(1);
    expect((await invoice()).paidHalalas).toBe(2500);
    expect([await paid(),await outstanding(),await net('1125'),await balance()]).toEqual([3500,6500,3500,10000]);
    for(const r of receipts) expect((await undoReceipt(req({}),{params:{id:r.id}})).status).toBe(409);
    await match();
  });
  for(const status of ['bounced','cancelled']) it('rolls back every pending allocation on '+status, async()=>{
    const {id}=await ok(split());
    await ok(transition(id,status));
    expect([await paid(),await net('1125'),await outstanding(),await balance()]).toEqual([0,0,10000,10000]);
    expect((await vouchers()).filter(r=>r.originalVoucherId)).toHaveLength(2);
    await match();
  });
  it('records one return against the bank after collection, never against cheques on hand',async()=>{
    const id=await cleared();
    const attempts=await Promise.all([bounce(id),bounce(id)]);
    expect(attempts.map(r=>r.status).sort()).toEqual([200,422]);
    expect([await balance(),await net('1110'),await net('1125'),await paid()]).toEqual([10000,0,0,0]);
    expect((await entries()).filter(e=>e.descriptionAr?.includes('Bank return 17'))).toHaveLength(1);
    await match();
  });
  it('restores supplier and bank on return of a settled outgoing cheque',async()=>{
    const id=await cleared(true);
    await ok(bounce(id));
    expect([await due(),await balance(),await net('1110')]).toEqual([10000,10000,0]);
    expect((await bounce(id)).status).toBe(422);
    await match();
  });
  it('requires reason and privileged role and rejects cancellation after settlement',async()=>{
    const id=await cleared();
    expect((await bounce(id,'  ')).status).toBe(422);
    expect((await transition(id,'cancelled')).status).toBe(422);
    role='accountant';
    expect((await bounce(id)).status).toBe(403);
    expect(await checkStatus(id)).toBe('cleared');
    await match();
  });
  it('does not guess the bank on a legacy clearance',async()=>{
    await getTestDb().insert(cheques).values({id:agencyId,agencyId,chequeNumber:'old',type:'incoming',
      status:'cleared',amountHalalas:3500,bankAccountId:bank});
    expect((await bounce(agencyId)).status).toBe(409);
    expect(await entries()).toHaveLength(0);
  });
  it('refuses to invent a missing collection movement',async()=>{
    const {id}=await ok(send());
    await getTestDb().update(cheques).set({status:'cleared'}).where(eq(cheques.id,id));
    expect((await bounce(id)).status).toBe(409);
    expect([await paid(),await balance()]).toEqual([3500,10000]);
    expect(await vouchers()).toHaveLength(1);
  });
  it('keeps the allocation intact if a return would overdraw the account',async()=>{
    const id=await cleared();
    await ok(withdraw(13000));
    expect((await bounce(id)).status).toBe(422);
    expect([await paid(),await balance()]).toEqual([3500,500]);
    expect(await checkStatus(id)).toBe('cleared');
    await match();
  });
  it('respects a close between settlement and return',async()=>{
    const id=await cleared();
    const [year,month]=today.split('-').map(Number);
    await getTestDb().insert(accountingPeriods).values({id:agencyId,agencyId,periodYear:year!,periodMonth:month!,isLocked:true});
    const response=await bounce(id);
    expect(response.status).toBe(422);
    expect((await response.json()).error).toContain('مقفلة');
    expect(await checkStatus(id)).toBe('cleared');
  });
  it('rejects simultaneous single and multiple allocation formats',async()=>{
    expect((await split({invoiceId})).status).toBe(422);
    expect((await send('outgoing',{allocations:parts()})).status).toBe(422);
    expect(await entries()).toHaveLength(0);
  });
  it('rejects duplicate lines, total mismatch, non-integer and cross-customer allocation',async()=>{
    for(const allocations of [[],[parts()[0],{invoiceId,amountHalalas:1000}],
      [parts()[0]],[{invoiceId,amountHalalas:3500.5}],[null]]) {
      expect((await split({allocations})).status).toBe(422);
    }
    await getTestDb().insert(customers).values({agencyId,id:agencyId+'other',nameAr:'عميل'});
    await getTestDb().update(invoices).set({customerId:agencyId+'other'}).where(eq(invoices.id,invoiceId+'2'));
    expect((await split()).status).toBe(422);
    expect(await vouchers()).toHaveLength(0);
    expect(await paid()).toBe(0);
  });
  it('rolls back the first invoice when the second is overallocated',async()=>{
    expect((await split({amountHalalas:7500,allocations:[parts()[0],{invoiceId:invoiceId+'2',amountHalalas:5000}]})).status).toBe(400);
    expect([await paid(),(await invoice()).paidHalalas]).toEqual([0,0]);
    expect(await entries()).toHaveLength(0);
  });
  it('serializes competing splits even when the selected order differs',async()=>{
    const allocations=[{invoiceId,amountHalalas:4000},{invoiceId:invoiceId+'2',amountHalalas:2000}];
    const results=await Promise.all([split({amountHalalas:6000,allocations}),
      split({chequeNumber:'C2',amountHalalas:6000,allocations:[...allocations].reverse()})]);
    expect(results.map(r=>r.status).sort()).toEqual([200,400]);
    expect(await paid()).toBe(6000);
    await match();
  });
  it('does not overcollect when an ordinary receipt races the second invoice',async()=>{
    const results=await Promise.all([split(),receipt(req({invoiceId:invoiceId+'2',customerNameAr:'عميل',amountHalalas:3500,
      paymentMethod:'bank_transfer',bankAccountId:bank,idempotencyKey:crypto.randomUUID()}))]);
    expect(results.map(r=>r.status).sort()).toEqual([200,400]);
    expect(await paid()).toBe(3500);
    await match();
  });
  it('reopens only the non-credited balance after a split cheque is returned',async()=>{
    const {id}=await ok(split());
    await ok(transition(id,'cleared'));
    await ok(credit(req({originalInvoiceId:invoiceId,reason:'تعديل',subtotalHalalas:5000,idempotencyKey:crypto.randomUUID()})));
    expect(await net('2300')).toBe(-1500);
    await ok(bounce(id));
    expect([await net('2300'),await net('1125'),await net('1110'),await paid(),await outstanding()]).toEqual([0,0,0,0,5000]);
    await match();
  });
  it('rolls back bank and voucher changes on a late posting failure',async()=>{
    const {id}=await ok(split());
    await ok(transition(id,'cleared'));
    vi.spyOn(counters,'getNextJournalNumber').mockRejectedValueOnce(new Error('simulated failure'));
    expect((await bounce(id)).status).toBe(500);
    expect([await balance(),await paid()]).toEqual([13500,3500]);
    expect(await vouchers()).toHaveLength(2);
    expect(await checkStatus(id)).toBe('cleared');
    await ok(bounce(id));
    await match();
  });
  for(const outgoing of [false,true]) it('preserves a matched statement and reconciles the separate return '+(outgoing?'out':'in'),async()=>{
    const id=await cleared(outgoing);
    const txs=()=>getTestDb().select().from(bankTransactions).where(eq(bankTransactions.bankAccountId,bank));
    const snapshot=async()=> (await getTestDb().select().from(bankAccounts).where(eq(bankAccounts.id,bank)))[0]!.reconciledBalanceHalalas;
    const postStatement=(movement:string,total:number)=>ok(reconcile(req({bankAccountId:bank,statementDate:today,
      statementBalanceHalalas:total,transactionIds:[movement]})));
    const [original]=await txs();
    const first=outgoing?6500:13500;
    expect((await postStatement(original!.id,first)).discrepancyHalalas).toBe(0);
    await ok(bounce(id));
    const rows=await txs();
    expect(rows).toHaveLength(2);
    expect(rows.find(r=>r.id===original!.id)?.isReconciled).toBe(true);
    expect(await snapshot()).toBe(first);
    const reversal=rows.find(r=>r.sourceType==='reversal')!;
    expect(reversal).toMatchObject({reference:id,isReconciled:false,amountHalalas:3500});
    expect((await postStatement(reversal.id,10000)).discrepancyHalalas).toBe(0);
    expect([await snapshot(),await balance(),await net('1110')]).toEqual([10000,10000,0]);
    expect((await txs()).every(r=>r.isReconciled)).toBe(true);
    await match();
  });
});
