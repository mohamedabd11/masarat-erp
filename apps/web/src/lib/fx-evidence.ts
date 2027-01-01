import { isIsoDateOnly } from './fx';

export function rateDateStatus(effectiveDate: string, asOf: string): 'same-date' | 'previous-date' | 'future' | 'invalid' {
  if (!isIsoDateOnly(effectiveDate) || !isIsoDateOnly(asOf)) return 'invalid';
  return effectiveDate === asOf ? 'same-date' : effectiveDate < asOf ? 'previous-date' : 'future';
}
export interface FxRateEvidence {
  id: string; currency: string; rate: number; effectiveDate: string;
  source: 'manual' | 'unrecorded'; recordedAt: string | null;
  dateStatus: ReturnType<typeof rateDateStatus>;
}
