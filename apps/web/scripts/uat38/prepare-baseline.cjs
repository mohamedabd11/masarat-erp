const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process');
const root = path.resolve(__dirname, '../../../..');
const output = path.resolve(process.argv[2] || path.join(__dirname, '.baseline'));
fs.mkdirSync(output, { recursive: true, mode: 0o700 });
for (const [name, file] of [['baseline-settings.ts', 'apps/web/src/app/api/settings/route.ts'], ['baseline-sync.ts', 'apps/web/src/app/api/auth/sync/route.ts']]) {
  fs.writeFileSync(path.join(output, name), cp.execFileSync('git', ['show', 'dc1d57b:' + file], { cwd: root }), { mode: 0o600 });
}
console.log('Prepared UAT-37 handler baseline for isolated comparisons.');
