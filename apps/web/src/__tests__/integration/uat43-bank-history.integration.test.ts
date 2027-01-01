import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { getTestDb, closeTestDb, sql, SKIP_IF_NO_DB } from './test-db';
import { agencies, bankAccounts, journalEntries, journalLines } from '@/lib/schema';
import { DELETE as remove } from '@/app/api/banking/accounts/[id]/route';
vi.mock('@/lib/db', () => ({ get db() { return getTestDb(); } }));
vi.mock('@/lib/api-auth', async load => ({ ...await load<typeof import('@/lib/api-auth')>(), verifyAuth: async () => ({ uid: 'synthetic', agencyId: agency, role: 'owner' }) }));
let agency: string;
describe.skipIf(SKIP_IF_NO_DB)('UAT42-UX23: bank deletion preserves posted history', () => {
  beforeEach(async () => { agency = 'uat43-bank-' + crypto.randomUUID(); await getTestDb().insert(agencies).values({ id: agency, nameAr: 'Synthetic' }); });
  afterEach(async () => { for (const table of ['audit_log','journal_lines','journal_entries','bank_accounts']) await sql(`DELETE FROM ${table} WHERE agency_id = '${agency}'`); await sql(`DELETE FROM agencies WHERE id = '${agency}'`); });
  afterAll(closeTestDb);
  const request = () => new Request('http://localhost/api', { method: 'DELETE' });
  it('rejects a zero-balance account with an opening journal and preserves every line', async () => {
    const db=getTestDb(),id=agency+'-account',entryId=agency+'-entry';
    await db.insert(bankAccounts).values({ id, agencyId: agency, nameAr: 'Bank', type: 'bank', currency: 'SAR' });
    await db.insert(journalEntries).values({ id:entryId,agencyId:agency,entryNumber:'JE-SYNTHETIC',date:'2026-12-30',source:'bank_opening',sourceId:id,isPosted:true,totalDebitHalalas:100,totalCreditHalalas:100 });
    await db.insert(journalLines).values([{id:entryId+'-d',agencyId:agency,entryId,accountCode:'1110',debitHalalas:100,creditHalalas:0},{id:entryId+'-c',agencyId:agency,entryId,accountCode:'3100',debitHalalas:0,creditHalalas:100}]);
    const before=await db.select().from(journalLines).where(eq(journalLines.entryId,entryId));
    const response=await remove(request(),{params:{id}});expect(response.status).toBe(409);expect(await response.json()).toMatchObject({canDeactivate:true});
    expect(await db.select().from(journalLines).where(eq(journalLines.entryId,entryId))).toEqual(before);
    expect(await db.select().from(journalEntries).where(eq(journalEntries.id,entryId))).toHaveLength(1);
    expect(await db.select().from(bankAccounts).where(eq(bankAccounts.id,id))).toHaveLength(1);
  });
  it('deletes only an unused account and gives the same absence status for an inaccessible ID', async () => {
    const id=agency+'-unused';await getTestDb().insert(bankAccounts).values({id,agencyId:agency,nameAr:'Unused',type:'bank',currency:'SAR'});
    expect((await remove(request(),{params:{id}})).status).toBe(200);
    expect(await getTestDb().select().from(bankAccounts).where(eq(bankAccounts.id,id))).toHaveLength(0);
    expect((await remove(request(),{params:{id:'foreign-synthetic-id'}})).status).toBe(404);
  });
});
