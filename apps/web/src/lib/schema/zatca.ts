import { bigint, check, index, jsonb, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type { ZatcaEnvironment } from '@masarat/zatca';
import { agencies } from './agencies';

export interface ZatcaStoredCredentials {
  privateKey: string;
  certificate: string;
  complianceToken: string;
  complianceSecret: string;
  requestId: string;
  finalToken?: string;
  finalSecret?: string;
}

export const zatcaProfiles = pgTable('zatca_profiles', {
  agencyId: text('agency_id').notNull().references(() => agencies.id, { onDelete: 'cascade' }),
  environment: text('environment').$type<ZatcaEnvironment>().notNull(),
  status: text('status').$type<'not_started' | 'pending_otp' | 'compliance' | 'production' | 'error'>().notNull().default('not_started'),
  vatNumber: text('vat_number'),
  credentials: jsonb('credentials').$type<ZatcaStoredCredentials>(),
  operation: text('operation'),
  operationSince: timestamp('operation_since', { withTimezone: true }),
  invoiceCounter: bigint('invoice_counter', { mode: 'number' }).notNull().default(0),
  lastInvoiceHash: text('last_invoice_hash'),
  onboardedAt: timestamp('onboarded_at', { withTimezone: true }),
  certificateExpiry: timestamp('certificate_expiry', { withTimezone: true }),
  errorMessage: text('error_message'),
}, table => [
  primaryKey({ columns: [table.agencyId, table.environment] }),
  check('zatca_profiles_environment_ck', sql`${table.environment} in ('developer', 'simulation', 'production')`),
]);

export type ZatcaDeveloperKind = 'b2c' | 'b2b' | 'credit_note';
export interface ZatcaDeveloperResult {
  status: 'submitted' | 'warning' | 'rejected' | 'error';
  upstreamStatus?: string;
  messages: { level: string; code: string; message: string }[];
}

export const zatcaDeveloperDocuments = pgTable('zatca_developer_documents', {
  id: text('id').primaryKey(),
  agencyId: text('agency_id').notNull().references(() => agencies.id, { onDelete: 'cascade' }),
  number: text('number').notNull(),
  kind: text('kind').$type<ZatcaDeveloperKind>().notNull(),
  originalId: text('original_id'),
  vatNumber: text('vat_number').notNull(),
  result: jsonb('result').$type<ZatcaDeveloperResult>(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [index('zatca_developer_documents_agency_idx').on(table.agencyId, table.createdAt)]);
