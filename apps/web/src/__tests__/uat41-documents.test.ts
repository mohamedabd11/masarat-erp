// @vitest-environment happy-dom
import { beforeEach, expect, it } from 'vitest';
import { makePrintTable } from '@/lib/print-table';
import { customerStatementEntries } from '@/lib/customer-statement-model';
import { receiptRefundAvailability } from '@/lib/receipt-refund-availability';
import { rateDateStatus } from '@/lib/fx-evidence';
import { readReportRange, readReportTab, writeReportQuery, writeReportRange, readReportDepth } from '@/lib/report-location';
import { amountInArabicWords } from '@/lib/sar-words';

beforeEach(() => window.history.replaceState(null, '', '/ar/reports'));
it('renders customer-supplied content as text, never executable markup', () => {
 const node = makePrintTable({ fields: [['Customer', '<img src=x onerror=alert(1)>']], columns: ['Description'], rows: [['<script>bad()</script>']], notes: ['Selected note'] });
 expect(node.querySelector('img,script')).toBeNull(); expect(node.textContent).toContain('<script>bad()</script>');
});
it('keeps opening, credit note, receipt and refund signs in the printable statement', () => {
 const result = customerStatementEntries({ statement: { openingBalanceHalalas: 2222 }, recentInvoices: [
  { id:'invoice',invoiceNumber:'INV-1',type:'388',status:'credit_noted',totalHalalas:1150,paidHalalas:0,issueDate:'2026-12-30',createdAt:'2026-12-30T08:00:00Z' },
  { id:'credit',invoiceNumber:'CN-1',type:'381',status:'issued',totalHalalas:1150,paidHalalas:0,issueDate:'2026-12-30',createdAt:'2026-12-30T09:00:00Z' },
 ],recentPayments:[{ id:'p1',voucherNumber:'RCT-1',amountHalalas:400,method:'cash',date:'2026-12-30',createdAt:'2026-12-30T08:30:00Z' },{ id:'r1',voucherNumber:'RCT-2',amountHalalas:-400,method:'cash',date:'2026-12-30',createdAt:'2026-12-30T09:30:00Z' }] });
 expect(result.reduce((sum,row)=>sum+row.debitH-row.creditH,0)).toBe(2222);
 expect(result.find(row=>row.reference==='RCT-2')?.debitH).toBe(400); expect(result.find(row=>row.reference==='CN-1')?.creditH).toBe(1150);
});
const invoice = { type:'388',status:'paid',totalHalalas:1150,paidHalalas:1150,creditedHalalas:0,cancelledHalalas:0 };
it.each([
 [{...invoice,paidHalalas:0,creditedHalalas:1150,cancelledHalalas:1150},0],
 [{...invoice,paidHalalas:400,creditedHalalas:1150,cancelledHalalas:1150},400],
 [{...invoice,paidHalalas:1150,creditedHalalas:0},400],
 [{...invoice,status:'cancelled'},0], [{...invoice,status:'draft'},0],
] as const)('derives refund availability from current invoice state %o', (snapshot, expected) => {
 expect(receiptRefundAvailability({kind:'payment',isRefund:false,amountHalalas:400,bookingId:'booking',invoiceSnapshot:snapshot})).toBe(expected);
 expect(receiptRefundAvailability({kind:'payment',isRefund:true,amountHalalas:400,bookingId:'booking',invoiceSnapshot:snapshot})).toBe(0);
});
it.each([
 ['2026-12-30','2026-12-30','same-date'],['2026-12-25','2026-12-27','previous-date'],
 ['2026-12-31','2026-12-30','future'],['2026-02-29','2026-03-01','invalid'],['2028-02-29','2028-03-01','previous-date'],
] as const)('describes dates without asserting market freshness %s %s', (effective, asOf, status) => expect(rateDateStatus(effective,asOf)).toBe(status));
it('keeps valid report/date/depth selection in a locale-independent URL', () => {
 writeReportQuery({report:'equity',equityDepth:'all'}); writeReportRange('equity',{from:'2026-12-31',to:'2027-01-01'});
 expect(readReportTab()).toBe('equity'); expect(readReportDepth('equity')).toBe('all'); expect(readReportRange('equity',null)).toEqual({from:'2026-12-31',to:'2027-01-01'});
 window.history.replaceState(null,'','/en/reports'+window.location.search); expect(readReportTab()).toBe('equity');
 writeReportRange('equity',{from:'2027-01-02',to:'2027-01-01'}); expect(readReportRange('equity',null)?.from).toBe('2026-12-31');
});
it('rejects forged reports and invalid parameters instead of applying them',()=>{
 writeReportQuery({report:'__proto__',vatFrom:'2026-12-31',vatTo:'2026-12-30'});expect(readReportTab()).toBe('overview');expect(readReportRange('vat',null)).toBeNull();
});
it.each([[1234,'أربع وثلاثون هللة'],[1203,'ثلاث هللات'],[1221,'إحدى وعشرون هللة'],[1212,'اثنتا عشرة هللة'],[-1234,'أربع وثلاثون هللة']] as const)('prints Arabic halala word order %s', (amount, words)=>expect(amountInArabicWords(amount)).toContain(words));
