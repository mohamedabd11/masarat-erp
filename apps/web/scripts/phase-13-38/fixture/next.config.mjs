import {resolve} from 'node:path';
const source=process.env.MASARAT_HTTP_TEST_SOURCE;
const url=process.env.DATABASE_URL??'';
if(source!=='/workspace/masarat-1338/apps/web'
  || !/^postgresql:\/\/(auditowner|auditlimited)@localhost:55440\/masarat1338_(limited|owner)_http\?host=%2Fworkspace%2Faudit1338%2Fsocket$/.test(url)
  || process.env.MASARAT_HTTP_TEST!=='isolated-13.38')throw Error('Dedicated local HTTP fixture required');
const sdk=resolve('sdk');
export default {
  poweredByHeader:false,
  async headers(){return [{source:'/:path*',headers:[{key:'X-Masarat-Test-Fixture',value:'isolated-13.38:'+new URL(url).pathname.slice(1)}]}];},
  transpilePackages:['@masarat/accounting','@masarat/zatca','@masarat/firebase','drizzle-orm','@neondatabase/serverless','firebase-admin'],
  experimental:{cpus:1},
  webpack(config){
    Object.assign(config.resolve.alias,{
      '@':resolve(source,'src'),
      '@neondatabase/serverless$':resolve(sdk,'postgres.js'),
      'drizzle-orm/neon-serverless$':resolve(sdk,'drizzle.js'),
      'firebase-admin/app$':resolve(sdk,'admin-app.js'),
      'firebase-admin/auth$':resolve(sdk,'admin-auth.js'),
      'firebase/auth$':resolve(sdk,'client-auth.js'),
      '@masarat/firebase$':resolve(sdk,'client-app.js'),
    });
    config.resolve.extensionAlias={'.js':['.ts','.tsx','.js','.jsx'],'.mjs':['.mts','.mjs']};
    return config;
  },
};
