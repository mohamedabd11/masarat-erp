'use client';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
export function ReportTableRegion({ isAr, label, children }: { isAr: boolean; label: string; children: ReactNode }) {
  const ref=useRef<HTMLDivElement>(null),id=useId();const [overflow,setOverflow]=useState(false);
  useEffect(()=>{
    const node=ref.current;if(!node)return;let active=true;
    const measure=()=>{if(active)setOverflow(node.scrollWidth>node.clientWidth+1)};
    const resize=typeof ResizeObserver==='undefined'?null:new ResizeObserver(measure);resize?.observe(node);if(node.firstElementChild)resize?.observe(node.firstElementChild);
    const mutation=new MutationObserver(measure);mutation.observe(node,{childList:true,subtree:true,characterData:true});
    window.addEventListener('resize',measure);measure();void document.fonts?.ready.then(measure);
    return()=>{active=false;resize?.disconnect();mutation.disconnect();window.removeEventListener('resize',measure)};
  },[]);
  return <div className="min-w-0">
    {overflow&&<p id={id} data-report-scroll-help className="mb-2 text-xs text-content-secondary print:hidden">{isAr ? 'يمكن تمرير الجدول لعرض جميع الأعمدة.' : 'Scroll the table to view every column.'}</p>}
    <div ref={ref} data-report-table-region className="max-w-full overflow-x-auto rounded focus-visible:ring-2 focus-visible:ring-brand-500" role={overflow?'region':undefined} tabIndex={overflow?0:undefined} aria-label={overflow?label:undefined} aria-describedby={overflow?id:undefined}>{children}</div>
  </div>;
}
