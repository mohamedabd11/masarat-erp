// Resolve only the already approved independent target through the Neon control plane.
// This module never logs credentials and never creates resources or deployments.
const assert = require('node:assert/strict');
const PROJECT_ID = 'purple-frost-73503353';
const API = 'https://console.neon.tech/api/v2';

async function resolveCleanNeon(apiKey, request = fetch) {
  assert(typeof apiKey === 'string' && apiKey.length >= 16, 'NEON_API_KEY is required for direct initialization');
  const get = async path => {
    const response = await request(API + path, {
      headers: { Authorization: 'Bearer ' + apiKey },
      redirect: 'error', signal: AbortSignal.timeout(30000),
    });
    assert(response.ok, 'Neon control-plane authorization failed: HTTP ' + response.status);
    return response.json();
  };
  const project = (await get('/projects/' + PROJECT_ID)).project;
  assert.equal(project?.id, PROJECT_ID, 'Unexpected Neon project');
  const endpoints = (await get('/projects/' + PROJECT_ID + '/endpoints')).endpoints;
  assert(Array.isArray(endpoints), 'Missing Neon endpoint inventory');
  const writable = endpoints.filter(e => e.project_id === PROJECT_ID && e.type === 'read_write');
  assert.equal(writable.length, 1, 'Expected exactly one independent writable endpoint');
  const endpoint = writable[0];
  assert.match(endpoint.id ?? '', /^ep-[a-z0-9-]+$/);
  assert.match(endpoint.host ?? '', /^[a-z0-9.-]+\.neon\.tech$/);
  assert.equal(endpoint.host.split('.')[0], endpoint.id, 'Endpoint host does not match its provider ID');
  const query = new URLSearchParams({ endpoint_id: endpoint.id, database_name: 'neondb', role_name: 'neondb_owner', pooled: 'false' });
  const connection = await get('/projects/' + PROJECT_ID + '/connection_uri?' + query);
  const url = new URL(connection.uri);
  assert(['postgres:', 'postgresql:'].includes(url.protocol));
  assert.equal(url.hostname, endpoint.host, 'Connection belongs to a different endpoint');
  assert.equal(decodeURIComponent(url.pathname), '/neondb');
  assert.equal(decodeURIComponent(url.username), 'neondb_owner');
  assert(url.password, 'Missing administrative database credential');
  url.searchParams.set('sslmode', 'verify-full');
  return { adminUrl: url.href, projectId: PROJECT_ID, endpointId: endpoint.id };
}

module.exports = { resolveCleanNeon, PROJECT_ID };
