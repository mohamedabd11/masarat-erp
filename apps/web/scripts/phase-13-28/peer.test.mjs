// Second copy of the real payment route, in a separate Node process and pg pool.
// The socket and synthetic auth are local test fixtures only.
import { createServer } from 'node:http';
import { once } from 'node:events';
import { it, expect, vi } from 'vitest';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { runWithTenant } from '@/lib/tenant-context';

const url = process.env.TEST_DATABASE_URL;
const match = /^postgresql:\/\/(auditlimited|auditowner)@localhost:55428\/(masarat1328_[a-z0-9_]+_mixed)\?host=%2Fworkspace%2Faudit1328%2Fsocket$/.exec(url);
if (!match || url !== process.env.DATABASE_URL || process.env.MASARAT_PEER !== 'yes') {
  throw Error('Dedicated local peer required');
}
const pool = new pg.Pool({user:match[1],database:match[2],host:'/workspace/audit1328/socket',port:55428,max:3});
vi.mock('@neondatabase/serverless', () => ({Pool: class {}}));
vi.mock('drizzle-orm/neon-serverless', () => ({drizzle: () => drizzle(pool)}));
vi.mock('@/lib/api-auth', async load => ({...await load(),
  verifyAuth: async () => ({uid:'peer',agencyId:'aa',role:'owner'})}));

it('serves local requests using an independent database connection', async()=>{
  const { POST } = await import('@/app/api/payments/record/route');
  const {rows:[db]} = await pool.query("select pg_backend_pid() pid,inet_server_addr() addr,current_setting('listen_addresses') tcp");
  expect(db.addr).toBeNull();
  expect(db.tcp).toBe('');
  const server=createServer(async(req,res)=>{
    try {
      if(req.url==='/ready')return res.end(JSON.stringify({node:process.pid,pg:db.pid}));
      if(req.url==='/stop'){res.end('{}');server.close();return}
      let body='';
      for await(const part of req)body+=part;
      const request=new Request('http://localhost/api/payments/record',{method:'POST',body,headers:req.headers});
      const response=await runWithTenant('aa',()=>POST(request));
      // Close the actual HTTP connection after commit, before returning any bytes.
      if(req.url==='/lose' && response.ok){res.destroy();return}
      res.statusCode=response.status;
      res.end(await response.text());
    }catch{res.statusCode=500;res.end('{}')}
  });
  const timeout=setTimeout(()=>server.close(),150000);
  try {
    server.listen('/workspace/audit1328/socket/'+match[2]+'.sock');
    await once(server,'close');
  }finally{clearTimeout(timeout);await pool.end()}
});
