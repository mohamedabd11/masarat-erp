export type ZatcaDeveloperAccessReason = 'available' | 'preview_required' | 'admin_required' | 'agency_not_allowed';

export interface ZatcaDeveloperAccess {
  available: boolean;
  reason: ZatcaDeveloperAccessReason;
  agencyId: string;
}

/** The UI receives its own agency's access decision, never the allowlist. */
export function zatcaDeveloperAccess(agencyId: string, role: string): ZatcaDeveloperAccess {
  const reason: ZatcaDeveloperAccessReason = !['owner', 'admin'].includes(role) ? 'admin_required'
    : process.env.VERCEL_ENV !== 'preview' ? 'preview_required'
    : !agencyId.trim() || !(process.env.MASARAT_ZATCA_DEVELOPER_AGENCIES ?? '').split(',').some(id => id.trim() === agencyId)
      ? 'agency_not_allowed' : 'available';
  return { available: reason === 'available', reason, agencyId };
}
