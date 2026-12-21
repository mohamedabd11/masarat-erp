import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';
const mode=process.env.TEST_DATABASE_URL?.match(/masarat1328_([a-z0-9_]+)\?/)?.[1] ?? '';
const suite=mode.endsWith('_mixed') ? 28 : mode.endsWith('_shared') ? 27 : /_(repeat|speed)$/.test(mode) ? 26 : /^(candidate|fixed|reverse_owner|reverse_limited)$/.test(mode) ? 19 :
  /_(outage|cutoff|tabs|vendors|anchor|expiry|isolation)$/.test(mode) ? 21 :
  /_(deleted|blackout|exhausted|strict|historical|retention|fees)$/.test(mode) ? 22 :
  /_(cancelrace|cancelwindow|inventory|issuance|fxproof|replaycheck)$/.test(mode) ? 23 :
  /_(delivery|devices|receipts|boundaries)$/.test(mode) ? 24 : mode.endsWith('_generation') ? 25 : 20;
const spec = process.env.MASARAT_PEER === 'yes' ? '28/peer' :
  mode.endsWith('_policy') ? '28/policy' : mode.endsWith('_formats') ? '28/formats' : suite+'/audit';
export default defineConfig({
  test: { include: ['scripts/phase-13-'+spec+'.test.mjs'], testTimeout:600000,hookTimeout:30000 },
  plugins:[{name:'phase-28-local-fixtures',enforce:'pre',transform(code,id){
    if (/phase-13-(19|20)\/audit\.test\.mjs$/.test(id)) return code.replace(/audit13(19|20)/g,'audit1328')
      .replace(/masarat13(19|20)_/g,'masarat1328_').replace(/554(19|20)/g,'55428');
  }}],
  resolve:{alias:{'@':resolve('src')}}
});
