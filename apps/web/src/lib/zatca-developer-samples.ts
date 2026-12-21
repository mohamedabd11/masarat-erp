import { buildInvoiceXml, signInvoiceXmlWithQr, type ZatcaInvoiceTypeCode } from '@masarat/zatca';
import { buildZatcaInvoiceRecord } from '@/lib/zatca-einvoice';

const address = {
  buildingNumber: '1234', streetName: 'Riyadh Test Street', district: 'Test District',
  city: 'Riyadh', postalCode: '12345', countryCode: 'SA' as const,
};

export function developerSample(input: {
  id: string; number: string; date: Date; vatNumber: string; business: boolean; type?: ZatcaInvoiceTypeCode;
  original?: { id: string; number: string }; invalidAddress?: boolean;
}) {
  const record = buildZatcaInvoiceRecord({
    uuid: input.id, invoiceNumber: input.number, issueDateTime: input.date,
    sellerNameAr: 'مسارات — بيانات اختبار', sellerNameEn: 'Masarat Sandbox', vatNumber: input.vatNumber, crNumber: '1010000000',
    buyerName: input.business ? 'Sandbox Test Company' : 'Sandbox Test Customer',
    buyerVatNumber: input.business ? '399999999800003' : null, buyerAddress: input.business ? address : null,
    vatRatePercent: 15, invoiceTypeCode: input.type, subtotalHalalas: 10000, vatHalalas: 1500, totalHalalas: 11500,
    originalInvoiceUuid: input.original?.id, originalInvoiceNumber: input.original?.number,
  });
  record.invoice.seller.address = input.invalidAddress ? { ...address, postalCode: 'TEST-INVALID' } : address;
  if (input.business) record.invoice.supplyDate = input.date.toISOString().slice(0, 10);
  if (input.type === '381' || input.type === '383') {
    record.invoice.paymentMeans = { code: '10', instructionNote: 'Sandbox test service adjustment' };
  }
  return record;
}

export function prepareZatcaSample(record: ReturnType<typeof buildZatcaInvoiceRecord>, pih: string, icv: number,
  privateKeyPem: string, certificatePem: string, invalidAddress = false) {
  const xml = buildInvoiceXml(record.invoice, pih, icv);
  // The sandbox can clear a document despite warnings for bad address values.
  // Include a duplicate seller country code in this fixture to exercise XSD rejection.
  const sampleXml = invalidAddress ? xml.replace('<cbc:IdentificationCode>SA</cbc:IdentificationCode>',
    '<cbc:IdentificationCode>SA</cbc:IdentificationCode><cbc:IdentificationCode>INVALID</cbc:IdentificationCode>') : xml;
  const signed = signInvoiceXmlWithQr({
    invoiceXml: sampleXml, privateKeyPem, certificatePem,
    sellerName: record.invoice.seller.nameAr, vatNumber: record.invoice.seller.vatNumber,
    issueDateTime: record.invoice.issueDateTime, totalWithVat: record.invoice.totals.grandTotal,
    totalVat: record.invoice.totals.totalVat,
  });
  return { invoiceHash: signed.invoiceHash, uuid: record.uuid, invoice: Buffer.from(signed.signedXml).toString('base64') };
}
