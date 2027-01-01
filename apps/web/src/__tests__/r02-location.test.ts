// @vitest-environment happy-dom
import {beforeEach,it,expect,vi} from 'vitest';
import {readDraftLocation,saveDraftLocation} from '@/lib/financial-draft-location';
const daily={from:'2026-12-31',to:'2026-12-31',compareFrom:'2026-12-30',compareTo:'2026-12-30'};
beforeEach(()=>{sessionStorage.clear();window.history.replaceState(null,'','/en/reports/financial-statements');vi.useRealTimers()});
it('retains four applied dates across locale, reload and reentry, scoped by subject',()=>{
 saveDraftLocation('A',daily,daily);window.history.replaceState(null,'',window.location.href.replace('/en/','/ar/'));expect(readDraftLocation('A')).toEqual({input:daily,applied:daily});
 window.history.replaceState(null,'','/ar/reports/financial-statements');expect(readDraftLocation('A').applied).toEqual(daily);expect(readDraftLocation('B').applied).not.toEqual(daily);
 expect(JSON.parse(sessionStorage.getItem('masarat.r02.periods:A')!)).toEqual({input:daily,applied:daily});
});
it('keeps invalid or unapplied draft dates separate from the applied period',()=>{
 const dirty={...daily,to:'2026-12-01'};saveDraftLocation('A',dirty,daily);expect(readDraftLocation('A')).toEqual({input:dirty,applied:daily});
 window.history.replaceState(null,'',window.location.href.replace('/en/','/ar/'));expect(readDraftLocation('A').input.to).toBe('2026-12-01');
});
it('rejects invalid, overlapping or partial applied URL periods',()=>{
 for(const values of [{...daily,to:'2026-02-30'},{...daily,compareTo:daily.from},{from:daily.from}]){window.history.replaceState(null,'','/ar/reports/financial-statements?'+new URLSearchParams(values));expect(readDraftLocation('A').applied).not.toEqual(values)}
});
it('works from URL when session storage is unavailable',()=>{
 const spy=vi.spyOn(Storage.prototype,'setItem').mockImplementation(()=>{throw Error('blocked')});saveDraftLocation('A',daily,daily);expect(readDraftLocation('A').applied).toEqual(daily);spy.mockRestore();
});
