import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';
const mode=process.env.TEST_DATABASE_URL?.match(/masarat1325_([a-z0-9_]+)\?/)?.[1] ?? '';
const suite=/^(candidate|fixed|reverse_owner|reverse_limited)$/.test(mode) ? 19 :
  /_(outage|cutoff|tabs|vendors|anchor|expiry|isolation)$/.test(mode) ? 21 :
  /_(deleted|blackout|exhausted|strict|historical|retention|fees)$/.test(mode) ? 22 :
  /_(cancelrace|cancelwindow|inventory|issuance|fxproof|replaycheck)$/.test(mode) ? 23 :
  /_(delivery|devices|receipts|boundaries)$/.test(mode) ? 24 : mode.endsWith('_generation') ? 25 : 20;
export default defineConfig({
  test: { include: ['scripts/phase-13-'+suite+'/audit.test.mjs'], testTimeout:600000,hookTimeout:30000 },
  plugins:[{name:'phase-25-local-fixtures',enforce:'pre',transform(code,id){
    if (/phase-13-(19|20)\/audit\.test\.mjs$/.test(id)) return code.replace(/audit13(19|20)/g,'audit1325')
      .replace(/masarat13(19|20)_/g,'masarat1325_').replace(/554(19|20)/g,'55425');
  }}],
  resolve:{alias:{'@':resolve('src')}}
});
