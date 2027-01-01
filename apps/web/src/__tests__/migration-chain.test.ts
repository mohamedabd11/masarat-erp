import { FINANCIAL_REVIEW_MIGRATIONS } from '@/lib/financial-review-migration';
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const migrationsDir = join(process.cwd(), 'drizzle');
const journal = JSON.parse(readFileSync(join(migrationsDir, 'meta', '_journal.json'), 'utf8')) as {
  entries: Array<{ idx: number; tag: string }>;
};

describe('registered database migration chain', () => {
  it('has one active SQL file for every journal entry in journal order', () => {
    const activeSql = readdirSync(migrationsDir)
      .filter(name => name.endsWith('.sql'))
      .sort();
    const tags = journal.entries.map(entry => entry.tag);

    expect(journal.entries.map(entry => entry.idx)).toEqual(
      Array.from({ length: journal.entries.length }, (_, idx) => idx),
    );
    expect(new Set(tags).size).toBe(tags.length);
    expect(activeSql).toEqual(tags.map(tag => `${tag}.sql`).sort());
  });

  it('keeps the latest schema snapshot aligned with the registered migration', () => {
    const last = journal.entries.at(-1)!;
    const number = last.tag.slice(0, 4);
    expect(Number(number)).toBe(last.idx);
    expect(readdirSync(join(migrationsDir, 'meta'))).toContain(`${number}_snapshot.json`);
  });

  it('applies the same nullable financial guards from the boot hook and the migration chain', () => {
    const migration = readFileSync(join(migrationsDir, '0009_phase_1322_financial_guards.sql'), 'utf8').trim();
    const boot = readFileSync(join(process.cwd(), 'src/instrumentation.ts'), 'utf8');
    expect(boot).toContain(migration);
    expect(migration.match(/ADD COLUMN IF NOT EXISTS/g)).toHaveLength(4);
    expect(migration).toContain('CREATE UNIQUE INDEX IF NOT EXISTS invoices_agency_refund_key_uq');
    expect(migration).not.toMatch(/UPDATE |DELETE |DROP /i);
  });

  it('keeps data backfills and tenant protection in the registered HR migration', () => {
    const sql = readFileSync(join(migrationsDir, '0006_registered_schema_completion.sql'), 'utf8');
    expect(sql).toContain("'gosi-new-2028-07-01'");
    expect(sql).toContain('INSERT INTO salary_advance_installments');
    expect(sql).toContain("WHERE sa.status IN ('paid', 'deducted', 'repaid')");
    expect(sql).toContain('employee_terminations_open_uq');
    expect(sql).toContain('FORCE ROW LEVEL SECURITY');
  });

  it('registers and backfills invoice credit and cancellation balances', () => {
    const sql = readFileSync(join(migrationsDir, '0007_clever_living_mummy.sql'), 'utf8');
    expect(sql).toContain('ADD COLUMN "credited_halalas"');
    expect(sql).toContain('ADD COLUMN "cancelled_halalas"');
    expect(sql).toContain('SUM("total_halalas")');
    expect(sql).toContain('WHERE "status" = \'refunded\'');
  });

  it('normalizes legacy invoices settled by credited balances', () => {
    const sql = readFileSync(join(migrationsDir, '0008_normalize_credited_invoice_status.sql'), 'utf8');
    expect(sql).toContain('"paid_halalas" + "credited_halalas" >= "total_halalas"');
    expect(sql).toContain("THEN 'credit_noted'");
    expect(sql).toContain("ELSE 'paid'");
  });
  it('keeps the additive review migration mirrored at boot and free of financial backfills',()=>{
    const ddl=readFileSync(join(migrationsDir,'0016_financial_statement_reviews.sql'),'utf8');
    expect(FINANCIAL_REVIEW_MIGRATIONS).toEqual(ddl.split('--> statement-breakpoint').map(s=>s.trim()).filter(Boolean));
    expect(ddl).toContain('AS RESTRICTIVE');expect(ddl).toContain('FORCE ROW LEVEL SECURITY');
    expect(ddl).not.toMatch(/^(UPDATE|DELETE|INSERT)\s/im);
  });

});
