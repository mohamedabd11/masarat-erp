'use client';

export const dynamic = 'force-dynamic';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { useAuth } from '@masarat/firebase';
import { Spinner } from '@/components/ui/Spinner';
import { PrintableInvoice } from '@/components/invoices/PrintableInvoice';
import { apiFetch } from '@/lib/api-client';
import type { ComponentProps } from 'react';
import { invoiceOutstanding, refundableCustomerCredit } from '@/lib/invoice-presentation';
import type { Invoice } from '@/lib/schema';

type PrintableInvoiceData = ComponentProps<typeof PrintableInvoice>['invoice'];

export default function PrintInvoicePage({
  params,
}: {
  params: { locale: string; id: string };
}) {
  const { user } = useAuth();
  const subject = JSON.stringify([user?.uid,user?.agencyId,user?.claims.role,params.id,params.locale]);
  const [loadedSubject,setLoadedSubject] = useState('');
  const [invoice, setInvoice] = useState<PrintableInvoiceData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    setLoading(true);setError('');setInvoice(null);setLoadedSubject(subject);

    async function load() {
      try {
        const [{ invoice: inv }, settingsResult] = await Promise.all([
          apiFetch<{ invoice: Invoice & {refundedHalalas?:number;originalInvoiceNumber?:string|null} }>(`/api/invoices/${params.id}`),
          apiFetch<{ agency: Record<string, unknown> }>('/api/settings?view=document'),
        ]);
        const ag = settingsResult.agency;
        if (cancelled) return;

        const grandTotal      = inv.totalHalalas;
        const subtotalExclVat = inv.subtotalHalalas ?? (grandTotal - inv.vatHalalas);
        const totalVat        = inv.vatHalalas;
        const isVatRegistered = !!(ag['isVatRegistered']) || (inv.vatHalalas > 0) || inv.isEInvoice;

        const rawItems = (inv.items as Record<string, unknown>[] | null) ?? [];
        const rawLines: PrintableInvoiceData['lines'] = rawItems.length > 0
          ? rawItems.map((l, idx) => {
              const qty          = Number(l['quantity'] ?? 1);
              // Stored as unitPriceHalalas (new format) or unitPriceExclVatHalalas (legacy)
              const unitPriceExcl = Number(l['unitPriceHalalas'] ?? l['unitPriceExclVatHalalas'] ?? 0);
              const vatAmt       = Number(l['vatHalalas'] ?? l['vatAmountHalalas'] ?? 0);
              const totalIncl    = Number(l['totalHalalas'] ?? l['totalInclVatHalalas'] ?? 0);
              const totalExcl    = unitPriceExcl * qty;
              const vatRate      = totalExcl > 0 ? vatAmt / totalExcl : Number(l['vatRate'] ?? 0);
              return {
                id:                      String(l['id'] ?? idx + 1),
                nameAr:                  String(l['description'] ?? l['nameAr'] ?? ''),
                nameEn:                  String(l['descriptionEn'] ?? l['nameEn'] ?? ''),
                quantity:                qty,
                unitCode:                'PCE',
                unitPriceExclVatHalalas: unitPriceExcl,
                totalExclVatHalalas:     totalExcl,
                vatRate,
                vatAmountHalalas:        vatAmt,
                totalInclVatHalalas:     totalIncl,
                vatCategory:             typeof l['vatCategory'] === 'string' ? l['vatCategory'] : undefined,
              };
            })
          : [{
              id: '1',
              nameAr: 'خدمة سفر',
              nameEn: 'Travel Service',
              quantity: 1,
              unitCode: 'PCE',
              unitPriceExclVatHalalas: subtotalExclVat,
              totalExclVatHalalas: subtotalExclVat,
              vatRate: totalVat > 0 ? 0.15 : 0,
              vatAmountHalalas: totalVat,
              totalInclVatHalalas: grandTotal,
            }];

        let zatcaQrDataUrl: string | undefined;
        const invRecord = inv as Record<string, unknown>;
        if (invRecord['zatcaQr'] || invRecord['zatcaHash']) {
          try {
            const qrRes = await apiFetch<{ dataUrl: string }>(`/api/invoices/${params.id}/qr`);
            zatcaQrDataUrl = qrRes.dataUrl;
          } catch { /* QR fetch failure is non-critical */ }
        }

        const mapped: PrintableInvoiceData = {
          invoiceNumber:   inv.invoiceNumber,
          uuid:            inv.zatcaUuid ?? '',
          issueDate:       new Date(inv.issueDate),
          dueDate:         inv.dueDate ? new Date(inv.dueDate) : undefined,
          invoiceTypeCode: (inv.type as '380' | '388' | '381' | '383') ?? '388',
          currency:        'SAR',
          originalInvoiceNumber: inv.originalInvoiceNumber ?? undefined,
          adjustmentReason: inv.type === '381' || inv.type === '383' ? inv.notes ?? undefined : undefined,
          seller: {
            nameAr:          (ag['nameAr'] as string | undefined) || inv.sellerNameAr || '',
            nameEn:          (ag['nameEn'] as string | undefined) || inv.sellerNameEn || '',
            vatNumber:       (ag['vatNumber'] as string | undefined) || inv.sellerVatNumber || '',
            crNumber:        (ag['crNumber'] as string | undefined) || inv.sellerCrNumber || '',
            isVatRegistered,
            logoUrl:         (ag['logoUrl'] as string | undefined) || undefined,
            address: {
              streetName:     (ag['streetName'] as string | undefined) || '',
              buildingNumber: (ag['buildingNumber'] as string | undefined) || '',
              district:       (ag['district'] as string | undefined) || '',
              city:           (ag['city'] as string | undefined) || inv.sellerAddress || '',
              postalCode:     (ag['postalCode'] as string | undefined) || '',
            },
            phone:           (ag['contactPhone'] as string | undefined) || (ag['phone'] as string | undefined) || '',
            email:           (ag['contactEmail'] as string | undefined) || '',
          },
          buyer: {
            nameAr:    inv.buyerNameAr ?? '',
            nameEn:    inv.buyerNameEn ?? '',
            phone:     inv.buyerPhone ?? '',
            vatNumber: inv.buyerVatNumber ?? undefined,
            address: inv.buyerAddress ?? undefined,
          },
          lines:   rawLines,
          totals: {
            subtotalExclVatHalalas: subtotalExclVat,
            totalVatHalalas:        totalVat,
            grandTotalHalalas:      grandTotal,
          },
          settlement:{refundedHalalas:inv.refundedHalalas,paidHalalas:inv.paidHalalas,creditedHalalas:inv.creditedHalalas,remainingHalalas:invoiceOutstanding(inv),refundableCreditHalalas:refundableCustomerCredit(inv),asOf:new Date().toISOString()},
          qrCodeData:  zatcaQrDataUrl,
          zatcaStatus: 'not_submitted',
        };

        if (!cancelled) setInvoice(mapped);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : (params.locale === 'ar' ? 'تعذّر تحميل المستند' : 'Unable to load document'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void load();
    return () => { cancelled = true; };
  }, [params.id, params.locale, user, subject]);

  if (loading || !user || loadedSubject !== subject) {
    return (
      <div className="min-h-screen bg-slate-100 flex items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  if (error || !invoice) {
    return (
      <div className="min-h-screen bg-slate-100 flex flex-col gap-4 items-center justify-center">
        <p role="status" className="text-slate-500">{error || (params.locale === 'ar' ? 'المستند غير متاح لهذا الحساب.' : 'This document is unavailable for this account.')}</p>
        <Link href={`/${params.locale}/invoices`} className="rounded-lg border px-4 py-2 text-brand-700">{params.locale === 'ar' ? 'العودة إلى الفواتير' : 'Back to invoices'}</Link>
      </div>
    );
  }

  return (
    <div className="min-h-screen min-w-0 bg-slate-100 py-3 sm:py-6">
      <PrintableInvoice invoice={invoice} />
    </div>
  );
}
