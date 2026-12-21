import type { BuyerAddress } from '../buyer-address';
import { pgTable, text, integer, bigint, boolean, timestamp, jsonb, index, uniqueIndex } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { agencies } from './agencies';
import { bookings } from './bookings';
import { customers } from './customers';

export const invoices = pgTable('invoices', {
  id:                text('id').primaryKey(),
  agencyId:          text('agency_id').notNull().references(() => agencies.id, { onDelete: 'cascade' }),
  invoiceNumber:     text('invoice_number').notNull(),
  type:              text('type').notNull().default('380'),   // 380=invoice 381=credit 383=debit
  bookingId:         text('booking_id').references(() => bookings.id),
  customerId:        text('customer_id').references(() => customers.id),
  // seller info (snapshot)
  sellerNameAr:      text('seller_name_ar'),
  sellerNameEn:      text('seller_name_en'),
  sellerVatNumber:   text('seller_vat_number'),
  sellerCrNumber:    text('seller_cr_number'),
  sellerAddress:     text('seller_address'),
  // buyer info (snapshot)
  buyerNameAr:       text('buyer_name_ar'),
  buyerNameEn:       text('buyer_name_en'),
  buyerPhone:        text('buyer_phone'),
  buyerEmail:        text('buyer_email'),
  buyerNationalId:   text('buyer_national_id'),
  // B2B: snapshot of the customer's VAT registration number at issuance —
  // presence of this field drives ZATCA B2B (clearance) vs B2C (reporting).
  buyerAddress:      jsonb('buyer_address').$type<BuyerAddress>(),
  buyerVatNumber:    text('buyer_vat_number'),
  // amounts
  subtotalHalalas:   bigint('subtotal_halalas', { mode: 'number' }).notNull().default(0),
  vatHalalas:        bigint('vat_halalas', { mode: 'number' }).notNull().default(0),
  totalHalalas:      bigint('total_halalas', { mode: 'number' }).notNull().default(0),
  paidHalalas:       bigint('paid_halalas', { mode: 'number' }).notNull().default(0),
  // Net value of linked credit notes that reduces the collectible invoice
  // balance. Kept on the original invoice for atomic payment/refund guards.
  creditedHalalas:   bigint('credited_halalas', { mode: 'number' }).notNull().default(0),
  // Gross portion of the original supply already unwound before retained
  // cancellation fees. Prevents sequential partial refunds over-reversing GL.
  cancelledHalalas:  bigint('cancelled_halalas', { mode: 'number' }).notNull().default(0),
  // Set once under the sale lock when moving from largest remainders.
  supplierReversalBaseHalalas: bigint('supplier_reversal_base_halalas', { mode: 'number' }),
  // Durable replay evidence on newly issued refund notes only.
  refundKeyDigest: text('refund_key_digest'),
  refundBodyDigest: text('refund_body_digest'),
  // Last resort when both operational retry writes fail.
  recognitionRetryAt: timestamp('recognition_retry_at'),
  // dates
  issueDate:         text('issue_date').notNull(),            // YYYY-MM-DD
  supplyDate:        text('supply_date'),
  dueDate:           text('due_date'),
  // status
  status:            text('status').notNull().default('issued'), // draft|issued|paid|cancelled|refunded
  paymentMethod:     text('payment_method'),
  paymentRef:        text('payment_ref'),
  // ZATCA
  zatcaUuid:         text('zatca_uuid'),
  zatcaEnvironment:  text('zatca_environment').$type<'simulation' | 'production'>(),
  // Legacy rows store the Phase 1 QR TLV here; once submitted via Phase 2 this
  // holds the real invoice hash (SHA-256 base64 of the canonical XML).
  zatcaHash:         text('zatca_hash'),
  isEInvoice:        boolean('is_e_invoice').notNull().default(false),
  // ZATCA Phase 2 submission tracking
  zatcaStatus:       text('zatca_status').notNull().default('not_submitted'), // not_submitted|pending|cleared|reported|warning|failed
  zatcaIcv:          bigint('zatca_icv', { mode: 'number' }),     // invoice counter value assigned at signing
  zatcaPih:          text('zatca_pih'),                           // previous invoice hash used in the chain
  zatcaQr:           text('zatca_qr'),                            // QR TLV base64 (Phase 1 at issuance, Phase 2 after signing)
  zatcaSignedXml:    text('zatca_signed_xml'),                    // signed UBL 2.1 XML
  zatcaSubmittedAt:  timestamp('zatca_submitted_at', { withTimezone: true }),
  zatcaResponse:     jsonb('zatca_response'),                     // validationResults from ZATCA
  // items stored as JSON array
  items:             jsonb('items'),
  notes:             text('notes'),
  originalInvoiceId: text('original_invoice_id'),  // for credit/debit notes (type 381/383)
  // IFRS 15 deferred revenue: for future-dated Umrah/Hajj/package invoices the
  // revenue is recognised on the travel date, not at issuance.
  deferredUntil:      text('deferred_until'),           // YYYY-MM-DD travel date (null = recognised immediately)
  revenueRecognizedAt: text('revenue_recognized_at'),   // YYYY-MM-DD when Dr 3201 / Cr 4100 was posted
  journalEntryId:    text('journal_entry_id'),
  createdBy:         text('created_by'),
  createdAt:         timestamp('created_at').notNull().defaultNow(),
  updatedAt:         timestamp('updated_at').notNull().defaultNow(),
}, (t) => [
  uniqueIndex('invoices_agency_refund_key_uq').on(t.agencyId, t.refundKeyDigest)
    .where(sql`${t.refundKeyDigest} is not null`),
  index('idx_invoices_agency').on(t.agencyId),
  index('idx_invoices_agency_status').on(t.agencyId, t.status),
  index('idx_invoices_agency_created').on(t.agencyId, t.createdAt),
  index('idx_invoices_customer').on(t.customerId),
  index('idx_invoices_booking').on(t.bookingId),
  index('idx_invoices_agency_deferred').on(t.agencyId, t.deferredUntil),
  // One ORIGINAL invoice per booking per agency. Restricted to original invoice
  // types (380 legacy / 388 simplified) so credit notes (381) and debit notes
  // (383) can reference the same booking_id — without this filter every
  // booking-linked refund collided (23505). Standalone invoices (bookingId NULL)
  // stay unconstrained (Postgres treats NULLs as distinct).
  uniqueIndex('invoices_one_per_booking')
    .on(t.agencyId, t.bookingId)
    .where(sql`type IN ('380','388') AND booking_id IS NOT NULL`),
  uniqueIndex('invoices_agency_number_uq').on(t.agencyId, t.invoiceNumber),
]);

export type Invoice    = typeof invoices.$inferSelect;
export type NewInvoice = typeof invoices.$inferInsert;
