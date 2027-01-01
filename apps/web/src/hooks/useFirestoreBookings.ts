'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { useAuth } from '@masarat/firebase';
import { apiFetch } from '@/lib/api-client';
import type { Booking } from '@/lib/schema';

export type BookingScopeKey = 'linkedActive' | 'linkedInactive' | 'unlinked' | 'cancelled';
export type BookingScope = Record<BookingScopeKey, {count:number; valueHalalas:number}>;
export type BookingListItem = Booking & {
  customerLinkState?: Exclude<BookingScopeKey,'cancelled'>;
  invoiceId?: string | null; invoiceNumber?: string | null; invoiceStatus?: string | null;
  invoiceTotalHalalas?: number | null; invoicePaidHalalas?: number | null; invoiceCreditedHalalas?: number | null; hasInvoice?: boolean;
};
export interface BookingSummary { scope?:BookingScope; total:number; revenueHalalas:number; paidHalalas?:number; statusCounts:Record<string,number> }
interface UseFirestoreBookingsOptions { enabled?:boolean; status?:string; type?:string; customTypeId?:string; pageSize?:number; q?:string; from?:string; to?:string }
interface Pagination { page:number; total:number; totalPages:number; pageSize:number }
interface Page { bookings:BookingListItem[]; pagination?:Pagination; summary?:BookingSummary }
export interface BookingsState {
  bookings:BookingListItem[]; loading:boolean; error:string|null; lastDoc:null; hasMore:boolean;
  loadNextPage:()=>Promise<void>; loadingMore:boolean; refresh:()=>void; pagination:Pagination|null; summary:BookingSummary|null;
}

export function useFirestoreBookings(options:UseFirestoreBookingsOptions={}):BookingsState {
  const {user}=useAuth();
  const [bookings,setBookings]=useState<BookingListItem[]>([]),[pagination,setPagination]=useState<Pagination|null>(null),[summary,setSummary]=useState<BookingSummary|null>(null);
  const [loading,setLoading]=useState(true),[loadingMore,setLoadingMore]=useState(false),[error,setError]=useState<string|null>(null),[tick,setTick]=useState(0),[dataScope,setDataScope]=useState('');
  const generation=useRef(0),more=useRef<AbortController|null>(null);
  const scope=JSON.stringify([user?.uid,user?.agencyId,user?.claims?.role,options.status,options.type,options.customTypeId,options.pageSize,options.q,options.from,options.to,options.enabled,tick]);
  const params=new URLSearchParams();
  for(const [key,value] of Object.entries({status:options.status,type:options.type,customTypeId:options.customTypeId,limit:options.pageSize,q:options.q,from:options.from,to:options.to})) if(value)params.set(key,String(value));
  const query=params.toString();
  useEffect(()=>{
    const ticket=++generation.current,controller=new AbortController();more.current?.abort();more.current=null;setLoadingMore(false);setBookings([]);setPagination(null);setSummary(null);setError(null);
    if(options.enabled===false||!user?.agencyId){setLoading(false);setDataScope(scope);return;}
    setLoading(true);
    apiFetch<Page>(`/api/bookings?${query}`,{signal:controller.signal}).then(data=>{
      if(ticket!==generation.current||controller.signal.aborted)return;
      setBookings(data.bookings);setPagination(data.pagination??{page:1,total:data.bookings.length,totalPages:1,pageSize:data.bookings.length});setSummary(data.summary??null);setDataScope(scope);
    }).catch(e=>{if(ticket===generation.current&&!controller.signal.aborted){setError(e.message);setDataScope(scope);}}).finally(()=>{if(ticket===generation.current&&!controller.signal.aborted)setLoading(false);});
    return()=>{controller.abort();more.current?.abort();generation.current++;};
  },[scope,query,options.enabled,user?.agencyId]);
  const loadNextPage=useCallback(async()=>{
    if(more.current||loading||!pagination||pagination.page>=pagination.totalPages||dataScope!==scope)return;
    const controller=new AbortController(),ticket=generation.current;more.current=controller;setLoadingMore(true);setError(null);
    try{
      const p=new URLSearchParams(query);p.set('page',String(pagination.page+1));
      const data=await apiFetch<Page>(`/api/bookings?${p}`,{signal:controller.signal});
      if(ticket!==generation.current||controller.signal.aborted)return;
      setBookings(previous=>{const seen=new Set(previous.map(row=>row.id));return [...previous,...data.bookings.filter(row=>!seen.has(row.id))];});
      setPagination(data.pagination??null);setSummary(data.summary??null);
    }catch(e){if(ticket===generation.current&&!controller.signal.aborted)setError(e instanceof Error?e.message:String(e));}
    finally{if(more.current===controller){more.current=null;setLoadingMore(false);}}
  },[loading,pagination,dataScope,scope,query]);
  const refresh=useCallback(()=>setTick(t=>t+1),[]);
  const visible=options.enabled!==false&&!!user?.agencyId&&dataScope===scope;
  return {bookings:visible?bookings:[],pagination:visible?pagination:null,summary:visible?summary:null,loading:options.enabled!==false&&!!user?.agencyId&&(loading||dataScope!==scope),error:visible?error:null,lastDoc:null,hasMore:visible&&!!pagination&&pagination.page<pagination.totalPages,loadNextPage,loadingMore,refresh};
}
