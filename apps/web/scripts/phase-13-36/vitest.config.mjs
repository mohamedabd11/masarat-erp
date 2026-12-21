import {defineConfig} from 'vitest/config';
import {resolve} from 'node:path';
export default defineConfig({
  test:{include:[process.env.TEST_DATABASE_URL?.includes('_clients?')?'scripts/phase-13-36/clients.test.mjs':'scripts/phase-13-36/audit.test.mjs'],testTimeout:30000,hookTimeout:45000},
  plugins:[{name:'phase36-local-fixture',enforce:'pre',transform(code,id){
    if(/phase-13-20\/audit\.test\.mjs$/.test(id))return code.replace(/audit1320/g,'audit1336')
      .replace(/masarat1320_/g,'masarat1336_').replace(/55420/g,'55438');
  }}],
  resolve:{alias:{'@':resolve('src')}}
});
