// Server-only rollout. Match the authenticated agency exactly, never a request
// field, tenant prefix or wildcard. Invalid policy cannot grant compatibility.
export function legacyReview(agencyId: string): 'required' | 'compatibility' | 'invalid' {
  const mode = process.env.MASARAT_LEGACY_REVIEW;
  const list = process.env.MASARAT_LEGACY_REVIEW_AGENCIES;
  if (mode === 'required') return 'required';
  if (mode === 'pilot') {
    const ids = list?.split(',').map(id => id.trim());
    if (!ids?.length || !agencyId || ids.some(id => !/^[A-Za-z0-9_.:-]+$/.test(id))) return 'invalid';
    return ids.includes(agencyId) ? 'required' : 'compatibility';
  }
  if ((mode === undefined || mode === 'compatibility') && !list) return 'compatibility';
  return 'invalid';
}
