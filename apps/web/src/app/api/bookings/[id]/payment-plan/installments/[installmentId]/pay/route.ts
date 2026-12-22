import { payPlanInstallment } from '@/lib/installment-payment';

export async function POST(request: Request, { params }: { params: { id: string; installmentId: string } }) {
  return payPlanInstallment(request, { bookingId: params.id, installmentId: params.installmentId });
}
