// Preload for local browser checks: use the application's declared browser policy.
const fs = require('node:fs'), path = require('node:path'), http = require('node:http');
const config = fs.readFileSync(path.resolve(__dirname, '../../next.config.mjs'), 'utf8');
const block = config.match(/const CSP = \[([\s\S]*?)\]\.join/);
if (!block) throw Error('Application CSP could not be read');
const directives = [...block[1].matchAll(/"([^"\n]+)"/g)].map(match => match[1]);
if (directives.length < 10) throw Error('Incomplete application CSP');
const policy = config.match(/key: 'Permissions-Policy',\s+value: '([^']+)'/);
if (!policy) throw Error('Application Permissions-Policy could not be read');
const headers = { 'Content-Security-Policy': directives.join('; '), 'X-Frame-Options': 'DENY', 'Permissions-Policy': policy[1] };
const original = http.createServer;
http.createServer = function (...args) {
  const index = args.findIndex(arg => typeof arg === 'function');
  if (index < 0) throw Error('An explicit local request handler is required');
  const handler = args[index];
  args[index] = (request, response) => { for (const [key, value] of Object.entries(headers)) response.setHeader(key, value); return handler(request, response); };
  return original.apply(this, args);
};
module.exports = { headers };
