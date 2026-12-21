import {defineConfig} from 'vitest/config';
import {resolve} from 'node:path';
export default defineConfig({
  test:{include:['scripts/phase-13-37/transport.test.mjs'],testTimeout:45000,hookTimeout:45000},
  plugins:[{name:'phase37-local-fixture',enforce:'pre',transform(code,id){
    if(/phase-13-20\/audit\.test\.mjs$/.test(id))return code.replace(/audit1320/g,'audit1337')
      .replace(/masarat1320_/g,'masarat1337_').replace(/55420/g,'55439');
  }}],
  resolve:{alias:{'@':resolve('src')}}
});
