import { confirmReportOutput } from '@/lib/report-output-access';

export const dynamic = 'force-dynamic';

export function GET(request: Request) {
  return confirmReportOutput(request, 'accounting');
}
