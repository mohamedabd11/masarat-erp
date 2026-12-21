import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

it('keeps both deployment roots aligned with the documented daily UTC schedule', () => {
  for (const path of ['vercel.json', '../../vercel.json']) {
    const config = JSON.parse(readFileSync(resolve(__dirname, '../..', path), 'utf8'));
    expect(config.crons).toEqual([
      { path: '/api/jobs/expire-pnrs', schedule: '0 2 * * *' },
      { path: '/api/jobs/reconcile-pending-tickets', schedule: '0 3 * * *' },
    ]);
  }
});
