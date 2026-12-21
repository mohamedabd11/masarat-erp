import { afterEach, describe, expect, it, vi } from 'vitest';
import { legacyReview } from '@/lib/legacy-review';

afterEach(() => { vi.unstubAllEnvs(); });

describe('legacy review rollout', () => {
  it('preserves the unconfigured default', () => {
    vi.stubEnv('MASARAT_LEGACY_REVIEW', '');
    vi.stubEnv('MASARAT_LEGACY_REVIEW_AGENCIES', '');
    delete process.env.MASARAT_LEGACY_REVIEW;
    delete process.env.MASARAT_LEGACY_REVIEW_AGENCIES;
    expect(legacyReview('aa')).toBe('compatibility');
  });

  it('matches exact IDs across a pilot, universal enforcement and rollback', () => {
    vi.stubEnv('MASARAT_LEGACY_REVIEW', 'pilot');
    vi.stubEnv('MASARAT_LEGACY_REVIEW_AGENCIES', 'aa, Branch-1, aa');
    expect(legacyReview('aa')).toBe('required');
    expect(legacyReview('Branch-1')).toBe('required');
    for (const id of ['a', 'aaa', 'AA', 'branch-1']) expect(legacyReview(id)).toBe('compatibility');
    vi.stubEnv('MASARAT_LEGACY_REVIEW', 'required');
    expect(legacyReview('bb')).toBe('required');
    vi.stubEnv('MASARAT_LEGACY_REVIEW', 'compatibility');
    expect(legacyReview('bb')).toBe('invalid');
    vi.stubEnv('MASARAT_LEGACY_REVIEW_AGENCIES', '');
    expect(legacyReview('aa')).toBe('compatibility');
  });

  it.each(['', 'require', 'off', 'required '])('rejects unknown mode "%s"', mode => {
    vi.stubEnv('MASARAT_LEGACY_REVIEW', mode);
    expect(legacyReview('aa')).toBe('invalid');
  });

  it.each(['', ' ', 'aa,', 'aa,,bb', '*', 'bb a', 'aa,*'])('rejects ambiguous pilot list "%s"', list => {
    vi.stubEnv('MASARAT_LEGACY_REVIEW', 'pilot');
    vi.stubEnv('MASARAT_LEGACY_REVIEW_AGENCIES', list);
    expect(legacyReview('aa')).toBe('invalid');
  });
});
