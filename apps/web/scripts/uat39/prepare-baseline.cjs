const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process');
const root = path.resolve(__dirname, '../../../..'), out = path.join(__dirname, '.baseline');
fs.mkdirSync(out, { recursive: true });
for (const name of ['InvoiceDetailClient', 'InvoicesClient']) {
  const file = 'apps/web/src/components/invoices/' + name + '.tsx';
  const content = cp.execFileSync('git', ['show', '62f6669:' + file], { cwd: root, encoding: 'utf8' })
    .replace("from './CreateDirectInvoiceModal'", "from '@/components/invoices/CreateDirectInvoiceModal'");
  fs.writeFileSync(path.join(out, name + '.tsx'), content);
}
console.log('Prepared original UAT-38 parent components for the two reproduction cases.');
