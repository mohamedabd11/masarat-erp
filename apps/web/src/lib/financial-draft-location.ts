import { previousReportYear, reportRangeIssue, todayIsoDate } from './report-dates';
import { writeReportQuery } from './report-location';
export type DraftPeriods={from:string;to:string;compareFrom:string;compareTo:string};
const keys=['from','to','compareFrom','compareTo'] as const;
export function validDraftPeriods(p:DraftPeriods){return !reportRangeIssue(p.from,p.to)&&!reportRangeIssue(p.compareFrom,p.compareTo)&&p.compareTo<p.from}
export function readDraftLocation(subject:string):{input:DraftPeriods;applied:DraftPeriods}{
 const to=todayIsoDate(),from=to.slice(0,4)+'-01-01';const fallback={from,to,compareFrom:previousReportYear(from),compareTo:previousReportYear(to)};
 if(typeof window==='undefined')return {input:fallback,applied:fallback};
 let saved:{input:DraftPeriods;applied:DraftPeriods}|null=null;
 try{const value=JSON.parse(sessionStorage.getItem('masarat.r02.periods:'+subject)||'null');if(value&&keys.every(k=>typeof value.input?.[k]==='string')&&validDraftPeriods(value.applied))saved=value}catch{/* Dates-only persistence is optional. */}
 const q=new URLSearchParams(window.location.search),fromQuery=Object.fromEntries(keys.map(k=>[k,q.get(k)||''])) as DraftPeriods;
 const applied=validDraftPeriods(fromQuery)?fromQuery:saved?.applied??fallback;
 const hasQuery=keys.some(k=>q.has(k)),hasDraft=keys.some(k=>q.has('draft'+k));
 const input=hasDraft?Object.fromEntries(keys.map(k=>[k,q.get('draft'+k)??applied[k]])) as DraftPeriods:hasQuery?applied:saved?.input??applied;
 return {input,applied};
}
export function saveDraftLocation(subject:string,input:DraftPeriods,applied:DraftPeriods){
 const dirty=keys.some(k=>input[k]!==applied[k]);
 writeReportQuery({...applied,...Object.fromEntries(keys.map(k=>['draft'+k,dirty?input[k]:null]))});
 try{sessionStorage.setItem('masarat.r02.periods:'+subject,JSON.stringify({input,applied}))}catch{/* URL remains canonical when storage is unavailable. */}
}
