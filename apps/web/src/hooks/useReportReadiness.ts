'use client';

import { useEffect } from 'react';

export type ReportReadyChange = (ready: boolean) => void;
export function useReportReadiness(ready: boolean, onChange?: ReportReadyChange) {
  useEffect(() => { onChange?.(ready); return () => onChange?.(false); }, [ready, onChange]);
}
