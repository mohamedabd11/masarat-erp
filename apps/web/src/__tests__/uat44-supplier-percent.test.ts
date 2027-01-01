import {expect,it} from 'vitest';
import {supplierDifferencePercent} from '@/lib/supplier-cash-report';
import {reportFileName,reportTitle} from '@/lib/report-catalog';
it.each([[0,-35366,null],[0,0,null],[10000,2500,25],[10000,-5000,-50],[-10000,5000,-50]])('uses value %s and difference %s without inventing zero percentages',(value,difference,expected)=>expect(supplierDifferencePercent(value!,difference!)).toBe(expected));
it.each([true,false])('uses the operational report identity in its %s filename',isAr=>{expect(reportTitle('supplier-profit',isAr)).not.toMatch(/ربحية|Profitability/);expect(reportFileName('supplier-profit',isAr,'2026-12-30')).toBe(isAr?'الحجوزات-وصافي-مدفوعات-الموردين-2026-12-30.csv':'bookings-and-net-supplier-payments-2026-12-30.csv');});
