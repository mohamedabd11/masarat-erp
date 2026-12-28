import { cn } from '@/lib/utils';

/** Neutral pending state. Access checks still finish before private content renders. */
export function AppLoadingState({locale,fullScreen=false}:{locale:string;fullScreen?:boolean}) {
  const label=locale==='ar'?'جارٍ التحميل…':'Loading…';
  return <div role="status" aria-live="polite" aria-busy="true" aria-label={label} className={cn('flex items-center justify-center bg-surface-muted',fullScreen?'fixed inset-0 z-50':'min-h-[40vh] w-full')}>
    <span aria-hidden="true" className="h-9 w-9 rounded-full border-[3px] border-brand-100 border-t-brand-600 animate-spin motion-reduce:animate-none" />
    <span className="sr-only">{label}</span>
  </div>;
}
