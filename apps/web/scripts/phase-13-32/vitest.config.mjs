import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';
const name=process.env.TEST_DATABASE_URL?.match(/masarat1332_([a-z0-9_]+)\?/)?.[1] ?? '';
const suite=name.endsWith('_legacy') ? '32/audit' : name.endsWith("_tax") ? "31/audit" : name.endsWith('_safety') ? '30/audit' : name.endsWith('_deleted') ? '22/audit' : name.endsWith('_shared') ? '27/audit' : name.endsWith('_policy') ? '28/policy' :
  name.endsWith('_formats') ? '28/formats' : name.endsWith('_repeat') ? '26/audit' :
  name.endsWith('_generation') ? '25/audit' :
  /_(matrix|statements|cases|contracts)$/.test(name) ? '20/audit' : '29/audit';
export default defineConfig({
  test: { include: ['scripts/phase-13-'+suite+'.test.mjs'], testTimeout:180000,hookTimeout:45000 },
  plugins:[{name:'phase-32-local-fixtures',enforce:'pre',transform(code,id){
    if (/phase-13-20\/audit\.test\.mjs$/.test(id)) return code.replace(/audit1320/g,'audit1332')
      .replace(/masarat1320_/g,'masarat1332_').replace(/55420/g,'55434');
  }}],
  resolve:{alias:{'@':resolve('src')}}
});
