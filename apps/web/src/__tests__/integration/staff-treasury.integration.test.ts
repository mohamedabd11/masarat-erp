import { afterEach, afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { POST as ownerFunding, GET as alignment } from '@/app/api/banking/ledger-alignment/route';
import { GET as journalList } from '@/app/api/accounting/journal/route';
import { employeeContracts, payslips, journalEntries } from '@/lib/schema';
import { todayIsoDate } from '@/lib/report-dates';
import { getTestDb, closeTestDb, SKIP_IF_NO_DB, sql } from './test-db';
import { agencies, bankAccounts, bankTransactions, employees, employeeTerminations,
  salaryAdvanceInstallments, salaryAdvances, chartOfAccounts } from '@/lib/schema';
import { POST as post } from '@/app/api/employees/advances/route';
import { PATCH as change } from '@/app/api/employees/advances/[id]/route';
import { POST as accrue } from '@/app/api/employees/payslips/route';
import { POST as pay } from '@/app/api/salary-payments/route';
import { PATCH as settle } from '@/app/api/employees/terminations/[id]/route';
import { POST as transact } from '@/app/api/banking/transactions/route';
import { POST as manual } from '@/app/api/accounting/journal/route';
import * as periods from '@/lib/period-lock';
import * as counters from '@/lib/invoice-counter';

vi.mock('@/lib/db', () => ({ get db() { return getTestDb(); } }));
vi.mock('@/lib/api-auth', async load => ({
  ...await load<typeof import('@/lib/api-auth')>(),
  verifyAuth: async () => ({ uid: 'review', role: 'owner', agencyId }),
}));

let agencyId: string, employeeId: string, bank: string, cash: string;
const month = '2025-03';
const today = new Date().toISOString().slice(0,10);
const req = (data: object) => new Request('http://localhost/api',{method:'POST',body:JSON.stringify(data)});
async function ok(p:Promise<Response>) {
  const r = await p, body = await r.json();
  expect(r.ok, JSON.stringify(body)).toBe(true);
  return body;
}
const issue = (extra={}) => post(req({employeeId, amountHalalas:5000, deductFrom:month, paymentMethod:'cash', ...extra}));
const repay = (id:string, extra={}) => change(req({action:'repay',paymentMethod:'bank_transfer',...extra}),{params:{id}});
const slip = () => accrue(req({employeeId,month,baseSalaryHalalas:100000}));
const payNet = (amountHalalas:number,extra={}) => pay(req({employeeId,month,amountHalalas,...extra}));
const balance = async (id:string) => (await getTestDb().select().from(bankAccounts).where(eq(bankAccounts.id,id)))[0]!.currentBalanceHalalas;
const moves = () => getTestDb().select().from(bankTransactions).where(eq(bankTransactions.agencyId,agencyId));
const ledger = async (code:string) => (await sql(`SELECT coalesce(sum(debit_halalas-credit_halalas),0)::int AS n
  FROM journal_lines WHERE agency_id='${agencyId}' AND account_code='${code}'`)).rows[0].n;
const account = (id:string,type='bank',props={}) => getTestDb().insert(bankAccounts).values({id,agencyId,nameAr:id,type,...props});
const fund = (id:string,n:number) => ok(transact(req({type:'deposit',bankAccountId:id,amountHalalas:n,date:today,counterAccountCode:'3100'})));

describe.skipIf(SKIP_IF_NO_DB)('payroll and treasury in PostgreSQL',()=>{
  beforeEach(async()=>{
    agencyId = 'staff-'+crypto.randomUUID();
    employeeId = agencyId+'e'; bank=agencyId+'b'; cash=agencyId+'c';
    await getTestDb().insert(agencies).values({id:agencyId,nameAr:'اختبار'});
    await getTestDb().insert(employees).values({id:employeeId,agencyId,nameAr:'اختبار',employeeNumber:'01',
      hireDate:'2020-01-01',salaryHalalas:100000,gosiScheme:'exempt'});
    await account(bank); await account(cash,'cash');
  });
  afterEach(async()=>{
    vi.restoreAllMocks();
    for(const t of ['audit_log','bank_transactions','bank_accounts','employee_terminations','salary_payments',
      'salary_advance_installments','payslips','salary_advances','employee_contracts','employees','journal_lines','journal_entries',
      'agency_counters','accounting_periods','idempotency_keys','cheques','chart_of_accounts']) {
      await sql(`DELETE FROM ${t} WHERE agency_id='${agencyId}'`);
    }
    await sql(`DELETE FROM agencies WHERE id='${agencyId}'`);
  });
  afterAll(closeTestDb);

  it('rejects an unfunded cash advance without creating a schedule or journal',async()=>{
    expect((await issue()).status).toBe(422);
    expect(await balance(cash)).toBe(0);
    expect(await moves()).toHaveLength(0);
    expect(await ledger('1140')).toBe(0);
    expect(await getTestDb().select().from(salaryAdvances).where(eq(salaryAdvances.agencyId,agencyId))).toHaveLength(0);
    expect(await getTestDb().select().from(salaryAdvanceInstallments).where(eq(salaryAdvanceInstallments.agencyId,agencyId))).toHaveLength(0);
  });
  it('ties salary accrual, deducted advance and net disbursement to both books',async()=>{
    await fund(bank,150000); await fund(cash,10000);
    await ok(issue({bankAccountId:cash}));
    const {netHalalas}=await ok(slip());
    expect(netHalalas).toBe(95000);
    expect(await ledger('1140')).toBe(0);
    expect(await ledger('2310')).toBe(-95000);
    expect(await balance(bank)).toBe(150000);
    await ok(payNet(netHalalas,{bankAccountId:bank}));
    expect(await ledger('2310')).toBe(0);
    expect([await ledger('1100'),await ledger('1110')]).toEqual([5000,55000]);
    expect([await balance(cash),await balance(bank)]).toEqual([5000,55000]);
    expect(await moves()).toHaveLength(4);
  });

  it('posts owner funding 5.55 to GL, treasury and the journal register together',async()=>{
    await getTestDb().insert(chartOfAccounts).values({id:agencyId+'capital',agencyId,code:'3100',nameAr:'رأس المال',type:'equity'});
    const result=await ok(ownerFunding(req({action:'fund',accountId:bank,amountHalalas:555,reference:'UAT22-5.55',idempotencyKey:crypto.randomUUID()})));
    expect(result.entryNumber).toBeTruthy();
    expect(await ledger('1110')).toBe(555);
    expect(await ledger('3100')).toBe(-555);
    expect(await balance(bank)).toBe(555);
    const control=await ok(alignment(new Request('http://localhost/api/banking/ledger-alignment')));
    expect(control.balances.find((row:{code:string})=>row.code==='1110')).toMatchObject({booksHalalas:555,ledgerHalalas:555,differenceHalalas:0});
    const list=await ok(journalList(new Request('http://localhost/api/accounting/journal?lines=1')));
    expect(list.summary).toMatchObject({total:1,totalDebit:555,totalCredit:555});
    expect(list.entries[0]).toMatchObject({source:'owner_funding',date:todayIsoDate()});
    expect(list.entries[0].lines).toHaveLength(2);
  });

  it('counts and sums all journals while returning bounded pages',async()=>{
    await getTestDb().insert(journalEntries).values(Array.from({length:105},(_,i)=>({
      id:agencyId+'j'+String(i).padStart(3,'0'),agencyId,entryNumber:'TEST-'+i,date:todayIsoDate(),
      totalDebitHalalas:100,totalCreditHalalas:100,isPosted:true,
    })));
    const read=(page:number)=>ok(journalList(new Request('http://localhost/api/accounting/journal?lines=1&page='+page)));
    const first=await read(1),second=await read(2);
    expect(first.entries).toHaveLength(100);
    expect(second.entries).toHaveLength(5);
    expect(first.summary).toMatchObject({total:105,totalDebit:10500,totalCredit:10500,balanced:105});
    expect(first.pagination).toMatchObject({total:105,totalPages:2});
    expect(new Set([...first.entries,...second.entries].map((row:{id:string})=>row.id)).size).toBe(105);
  });

  it('includes allowances and saved adjustments in salary expense and clears the deducted advance',async()=>{
    await fund(bank,200000);await fund(cash,10000);
    await getTestDb().insert(employeeContracts).values({id:agencyId+'contract',agencyId,employeeId,contractNumber:'C1',
      startDate:'2024-01-01',type:'full_time',status:'active',baseSalaryHalalas:100000,housingAllowanceHalalas:25000,
      transportAllowanceHalalas:10000,otherAllowancesHalalas:5000});
    const advance=await ok(issue({bankAccountId:cash}));
    const created=await ok(accrue(req({employeeId,month,baseSalaryHalalas:100000,otherAllowancesHalalas:2000,deductionsHalalas:500})));
    const [persisted]=await getTestDb().select().from(payslips).where(eq(payslips.id,created.id));
    expect(persisted).toMatchObject({grossHalalas:142000,otherAllowancesHalalas:7000,deductionsHalalas:500,advanceDeductionHalalas:5000,netHalalas:136500});
    expect(await ledger('6100')).toBe(142000);
    expect(await ledger('1140')).toBe(0);
    expect((await getTestDb().select().from(salaryAdvances).where(eq(salaryAdvances.id,advance.id)))[0]).toMatchObject({remainingHalalas:0,status:'deducted'});
    await ok(payNet(created.netHalalas,{bankAccountId:bank}));
    expect(await ledger('2310')).toBe(0);
    expect(await ledger('1110')).toBe(await balance(bank));
    expect(await ledger('1100')).toBe(await balance(cash));
  });
  it('repays once into the selected bank after issue from the cash drawer',async()=>{
    await fund(cash,10000);
    const {id}=await ok(issue());
    const result=await Promise.all([repay(id),repay(id)]);
    expect(result.map(r=>r.status).sort()).toEqual([200,409]);
    expect(await ledger('1140')).toBe(0);
    expect([await balance(cash),await balance(bank)]).toEqual([5000,5000]);
    expect(await moves()).toHaveLength(3);
  });
  it('disburses a termination once and preserves the payment link',async()=>{
    await fund(bank,10000);
    const id=agencyId+'termination';
    await getTestDb().insert(employeeTerminations).values({id,agencyId,employeeId,terminationDate:'2025-04-01',
      terminationType:'contract_end',lastWageHalalas:100000,baseBenefitHalalas:3000,settlementHalalas:3000});
    const act=(action:string)=>settle(req({action,bankAccountId:bank}),{params:{id}});
    await ok(act('approve'));
    expect(await balance(bank)).toBe(10000);
    expect((await Promise.all([act('pay'),act('pay')])).map(r=>r.status).sort()).toEqual([200,409]);
    expect(await ledger('2510')).toBe(0);
    expect(await ledger('1110')).toBe(7000);
    expect(await balance(bank)).toBe(7000);
    expect((await moves()).filter(r=>r.sourceId===id)).toHaveLength(1);
  });
  it('requires a choice for multiple banks, then accepts a valid choice',async()=>{
    await account(bank+'2'); await fund(bank+'2',120000);
    await ok(slip());
    expect((await payNet(100000)).status).toBe(422);
    expect(await ledger('2310')).toBe(-100000);
    await ok(payNet(100000,{bankAccountId:bank+'2'}));
    expect([await balance(bank),await balance(bank+'2')]).toEqual([0,20000]);
  });
  it('rejects an unrelated account identifier before creating the advance',async()=>{
    expect((await issue({bankAccountId:'unknown'})).status).toBe(404);
    expect(await getTestDb().select().from(salaryAdvances).where(eq(salaryAdvances.agencyId,agencyId))).toHaveLength(0);
    expect(await ledger('1140')).toBe(0);
  });
  it('does not book an installment against a month with an existing payslip',async()=>{
    await ok(slip());
    expect((await issue()).status).toBe(409);
    expect(await ledger('1140')).toBe(0);
  });
  it('detects deferral after payroll calculation but before its writes',async()=>{
    await fund(cash,5000);
    const {id}=await ok(issue());
    const [row]=await getTestDb().select().from(salaryAdvanceInstallments).where(eq(salaryAdvanceInstallments.advanceId,id));
    const check=periods.assertPeriodOpen;
    vi.spyOn(periods,'assertPeriodOpen').mockImplementationOnce(async(...args)=>{
      await ok(change(req({action:'defer',installmentId:row!.id,dueMonth:'2025-04'}),{params:{id}}));
      return check(...args);
    });
    const result=await slip();
    console.log('deferred payslip',result.status,await ledger('1140'));
    expect(result.status).toBe(409);
    expect(await ledger('1140')).toBe(5000);
    expect((await ok(slip())).netHalalas).toBe(100000);
  });
  it('does not collect an installment twice when payroll and early repayment overlap',async()=>{
    await fund(cash,5000);
    const {id}=await ok(issue());
    const check=periods.assertPeriodOpen;
    let payroll!:Promise<Response>;
    vi.spyOn(periods,'assertPeriodOpen').mockImplementationOnce(async(...args)=>{
      payroll=slip();
      await Promise.race([payroll,new Promise(resolve=>setTimeout(resolve,350))]);
      return check(...args);
    });
    const receipt=await repay(id);
    const salary=await payroll;
    console.log('overlap status and GL 1140',receipt.status,salary.status,await ledger('1140'));
    expect([receipt.status,salary.status].sort()).toEqual([200,409]);
    expect(await ledger('1140')).toBe(0);
  });
  it('rolls back the movement and schedule on counter failure',async()=>{
    await fund(cash,7000);
    vi.spyOn(counters,'getNextJournalNumber').mockRejectedValueOnce(new Error('simulated counter failure'));
    expect((await issue()).status).toBe(500);
    expect(await balance(cash)).toBe(7000);
    expect(await moves()).toHaveLength(1);
    expect(await ledger('1140')).toBe(0);
  });
  it('keeps the salary liability until actual payment and rejects a double payment',async()=>{
    await fund(bank,120000); await ok(slip());
    expect((await payNet(90000)).status).toBe(422);
    const items=await Promise.all([payNet(100000),payNet(100000)]);
    expect(items.map(i=>i.status).sort()).toEqual([200,409]);
    expect(await ledger('2310')).toBe(0);
    expect(await ledger('1110')).toBe(20000);
    expect(await balance(bank)).toBe(20000);
    expect(await moves()).toHaveLength(2);
  });
  it('does not accept the opposite treasury control as a one-sided deposit',async()=>{
    expect((await transact(req({date:today,type:'deposit',bankAccountId:bank,amountHalalas:3000,counterAccountCode:'1100'}))).status).toBe(400);
    expect(await ledger('1100')).toBe(0);
    expect(await moves()).toHaveLength(0);
  });

  async function journal(isPosted=true,bankAccountId?:string) {
    for(const code of ['1110','3100']) await getTestDb().insert(chartOfAccounts)
      .values({id:agencyId+code,agencyId,code,nameAr:code,type:code==='1110'?'asset':'equity',allowDirectEntry:true});
    return manual(req({date:today,isPosted,source:'manual',lines:[
      {accountCode:'1110',accountNameAr:'بنك',debitHalalas:2000,creditHalalas:0,bankAccountId},
      {accountCode:'1110',accountNameAr:'بنك',debitHalalas:3000,creditHalalas:0,bankAccountId},
      {accountCode:'3100',accountNameAr:'رأس المال',debitHalalas:0,creditHalalas:5000},
    ]}));
  }
  it('links both manual lines to the chosen book and one posted entry',async()=>{
    await account(bank+'2');
    const {id}=await ok(journal(true,bank+'2'));
    expect(await ledger('1110')).toBe(5000);
    expect([await balance(bank),await balance(bank+'2')]).toEqual([0,5000]);
    expect((await moves()).every(m=>m.sourceId===id)).toBe(true);
    expect((await moves()).reduce((n,m)=>n+m.amountHalalas,0)).toBe(5000);
  });
  it('does not move money for a draft',async()=>{
    await ok(journal(false,bank));
    expect(await balance(bank)).toBe(0);
    expect(await moves()).toHaveLength(0);
  });
  it('rejects a manual posting to the wrong kind of book',async()=>{
    expect((await journal(true,cash)).status).toBe(422);
    expect(await ledger('1110')).toBe(0);
  });
  it('rejects a manual journal missing the choice between two banks',async()=>{
    await account(bank+'2');
    expect((await journal()).status).toBe(422);
    expect(await ledger('1110')).toBe(0);
  });
  it('keeps card settlement separate from cash and bank',async()=>{
    await ok(slip());
    await ok(payNet(100000,{paymentMethod:'card'}));
    expect(await ledger('1115')).toBe(-100000);
    expect(await moves()).toHaveLength(0);
  });
});
