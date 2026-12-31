import {describe,it,expect} from 'vitest';
import {reportCurrencyLabel,reportHeading} from '@/lib/report-heading';
import {REPORT_GROUP_LABEL,REPORT_CATALOG} from '@/lib/report-catalog';
import {reportCount} from '@/lib/report-count';
import {customerStatementEntries} from '@/lib/customer-statement-model';
describe('report document semantics',()=>{
 it.each([true,false])('uses a single-currency name without duplicate ISO suffix (%s)',isAr=>{const text=reportCurrencyLabel(isAr);expect(text).toContain(isAr?'ريال سعودي':'Saudi riyal');expect(text).not.toContain('SAR');});
 it.each([true,false])('preserves actual and multiple currency identifiers (%s)',isAr=>{expect(reportCurrencyLabel(isAr,['USD'])).toContain('USD');expect(reportCurrencyLabel(isAr,['SAR','USD','SAR'])).toContain('SAR / USD');});
 it.each(['trial','bs','ar','ap'] as const)('labels %s balances as of the cutoff',id=>{const h=reportHeading(id,true,{kind:'asOf',asOf:'2026-12-31'});expect(h.lines[0]).toContain('كما في تاريخ');expect(h.lines[0]).toContain('31');expect(h.lines).toHaveLength(2);});
 it('retains an optional trial activity range separately from its balance date',()=>{expect(reportHeading('trial',false,{kind:'asOf',asOf:'2026-12-31',from:'2026-01-01'}).lines.join(' ')).toContain('Period activity from');});
 it.each([true,false])('gives flow reports a from/to period (%s)',isAr=>{const h=reportHeading('cashflow',isAr,{kind:'range',from:'2026-01-01',to:'2026-12-31'});expect(h.lines[0]).toContain(isAr?'من':'From');expect(h.lines[0]).toContain(isAr?'إلى':'to');});
 it('distinguishes tax group membership from draft status and retains supporting equity',()=>{expect(REPORT_GROUP_LABEL.vat).toEqual({ar:'الإقرارات الضريبية',en:'Tax returns'});expect(REPORT_GROUP_LABEL.statement.ar).toBe('القوائم المالية');expect(REPORT_CATALOG.equity.category).toBe('supporting');expect(REPORT_CATALOG.vat.ar).toBe('إقرار ضريبة القيمة المضافة');});
});
it.each([[0,'0 مستند'],[1,'مستند واحد'],[2,'مستندان'],[3,'3 مستندات'],[11,'11 مستندًا'],[52,'52 مستندًا'],[100,'100 مستند'],[-1,'-1 مستند']] as const)('keeps count %s meaningful in Arabic', (n,text)=>expect(reportCount(n,'document',true).replace(/\u200e/g,'')).toBe(text));
it.each([[1,'حجز واحد'],[2,'حجزان'],[3,'3 حجوزات'],[70,'70 حجزًا']] as const)('handles booking count %s',(n,text)=>expect(reportCount(n,'booking',true)).toBe(text));
it('keeps statement references separate without changing debit/credit effects',()=>{
 const entries=customerStatementEntries({recentInvoices:[{id:'i',invoiceNumber:'INV-ONLY',totalHalalas:1150,paidHalalas:400,type:'388',status:'partial',issueDate:'2026-12-31',createdAt:'2026-12-31'}],recentReceipts:[{id:'r',amountHalalas:-400,method:'cash',voucherNumber:'RCT-ONLY',date:'2026-12-31',createdAt:'2026-12-31'}]});
 expect(entries.find(x=>x.reference==='INV-ONLY')).toMatchObject({descAr:'فاتورة',descEn:'Invoice',debitH:1150,creditH:0});expect(entries.find(x=>x.reference==='RCT-ONLY')).toMatchObject({descAr:'استرداد دفعة',debitH:400,creditH:0});
 expect(entries.every(x=>!x.descAr.includes(x.reference)&&!x.descEn.includes(x.reference))).toBe(true);
});
it('keeps the invoice, receipt, credit note and refund cycle balanced with one reference per entry',()=>{
 const base={totalHalalas:1150,paidHalalas:0,status:'issued',issueDate:'2026-12-31',createdAt:'2026-12-31'};
 const payment={method:'cash',date:'2026-12-31',createdAt:'2026-12-31'};
 const rows=customerStatementEntries({recentInvoices:[{...base,id:'i',invoiceNumber:'INV-1',type:'388'},{...base,id:'cn',invoiceNumber:'CN-1',type:'381'}],recentReceipts:[{...payment,id:'pay',voucherNumber:'RCT-PAY',amountHalalas:400},{...payment,id:'refund',voucherNumber:'RCT-REF',amountHalalas:-400}]});
 expect(rows).toHaveLength(4);expect(rows.reduce((n,r)=>n+r.debitH-r.creditH,0)).toBe(0);expect(rows.reduce((n,r)=>n+r.debitH,0)).toBe(1550);expect(rows.find(r=>r.reference==='CN-1')?.descAr).toBe('إشعار دائن');expect(rows.every(r=>!r.descAr.includes(r.reference))).toBe(true);
});

it('quotes untrusted heading text safely for CSS and serialized style elements',async()=>{const{cssPrintText}=await import('@/lib/isolated-print');const text=cssPrintText('</style>"\\\nAgency');expect(text).not.toContain('</style>');expect(text).not.toContain('\n');expect(text).toContain('\\3c ');expect(text).toContain('\\A ');expect(text.startsWith('"')&&text.endsWith('"')).toBe(true);});
