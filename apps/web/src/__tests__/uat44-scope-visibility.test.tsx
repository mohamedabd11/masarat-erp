// @vitest-environment happy-dom
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {expect,it,vi} from 'vitest';
import {BookingScopeDetails} from '@/components/bookings/BookingScopeDetails';
import type {BookingListItem,BookingSummary} from '@/hooks/useFirestoreBookings';
it.each([true,false])('removes loaded directory details immediately after a permission revocation (Arabic=%s)',async isAr=>{
 vi.stubGlobal('React',React);vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);const host=document.body.appendChild(document.createElement('div')),root=createRoot(host);
 const summary:BookingSummary={total:1,revenueHalalas:630165,statusCounts:{},scope:{linkedActive:{count:1,valueHalalas:630165},linkedInactive:{count:0,valueHalalas:0},unlinked:{count:0,valueHalalas:0},cancelled:{count:0,valueHalalas:0}}};
 const bookings=[{id:'fixture',bookingNumber:'PRIVATE-SCOPE-BOOKING',status:'confirmed',totalPriceHalalas:630165,paidHalalas:112233,customerLinkState:'linkedActive'}] as BookingListItem[];
 try{
 await act(async()=>root.render(<BookingScopeDetails isAr={isAr} summary={summary} bookings={bookings} canViewCustomers canViewPayments/>));expect(host.textContent).toContain('PRIVATE-SCOPE-BOOKING');expect(host.textContent).toContain('1,122.33');
 await act(async()=>root.render(<BookingScopeDetails isAr={isAr} summary={summary} bookings={bookings} canViewCustomers canViewPayments={false}/>));expect(host.textContent).toContain('PRIVATE-SCOPE-BOOKING');expect(host.textContent).not.toContain('1,122.33');
 await act(async()=>root.render(<BookingScopeDetails isAr={isAr} summary={summary} bookings={bookings} canViewCustomers={false} canViewPayments={false}/>));expect(host.textContent).not.toContain('PRIVATE-SCOPE-BOOKING');expect(host.textContent).not.toContain('6,301.65');
 }finally{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();}
});
