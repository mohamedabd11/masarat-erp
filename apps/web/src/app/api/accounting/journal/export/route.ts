import { and, desc, eq, gte, lte } from 'drizzle-orm';
import writeXlsxFile from 'write-excel-file/node';
import { BusinessError, handleApiError, verifyAuth } from '@/lib/api-auth';
import { readForAgency } from '@/lib/db-context';
import { requireFeature } from '@/lib/feature-access';
import { isStrictIsoDate } from '@/lib/report-dates';
import { journalEntries } from '@/lib/schema';

export async function GET(request: Request) {
  try {
    const { agencyId } = await verifyAuth(request);
    const query = new URL(request.url).searchParams;
    const from = query.get('from');
    const to = query.get('to');
    const id = query.get('id');
    if ((from && !isStrictIsoDate(from)) || (to && !isStrictIsoDate(to)) || (from && to && from > to)) {
      throw new BusinessError('نطاق تاريخ اليومية غير صالح', 400);
    }

    const entries = await readForAgency(agencyId, async tx => {
      await requireFeature(agencyId, 'accounting', tx);
      return tx.select({
        number: journalEntries.entryNumber, date: journalEntries.date,
        descriptionAr: journalEntries.descriptionAr, descriptionEn: journalEntries.descriptionEn,
        debit: journalEntries.totalDebitHalalas, credit: journalEntries.totalCreditHalalas,
        posted: journalEntries.isPosted,
      }).from(journalEntries).where(and(
        eq(journalEntries.agencyId, agencyId),
        id ? eq(journalEntries.id, id) : undefined,
        from ? gte(journalEntries.date, from) : undefined,
        to ? lte(journalEntries.date, to) : undefined,
      )).orderBy(desc(journalEntries.date), desc(journalEntries.createdAt), desc(journalEntries.id));
    });

    const ar = query.get('locale') !== 'en';
    const money = (halalas: number) => ({ value: halalas / 100, type: Number, format: '0.00' });
    const string = (value: string) => ({ value, type: String });
    const header = ar
      ? ['رقم القيد', 'التاريخ', 'البيان', 'مدين (ريال)', 'دائن (ريال)', 'الحالة']
      : ['Journal number', 'Date', 'Description', 'Debit (SAR)', 'Credit (SAR)', 'Status'];
    const workbook = await writeXlsxFile([
      header.map(value => ({ ...string(value), fontWeight: 'bold' as const })),
      ...entries.map(entry => [
        string(entry.number), string(entry.date), string((ar ? entry.descriptionAr : entry.descriptionEn) || entry.descriptionAr || ''),
        money(entry.debit), money(entry.credit),
        string(entry.posted ? (ar ? 'مرحل' : 'Posted') : (ar ? 'مسودة' : 'Draft')),
      ]),
    ], { buffer: true, sheet: ar ? 'اليومية' : 'Journal', columns: [22, 15, 56, 16, 16, 14].map(width => ({ width })) });

    return new Response(new Uint8Array(workbook), { headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': 'attachment; filename="journal.xlsx"',
      'Cache-Control': 'private, no-store',
    } });
  } catch (error) {
    return handleApiError(error, 'journal_export_failed');
  }
}
