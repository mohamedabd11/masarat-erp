// Engineering check only: a disposable private object, no business documents or DB writes.
const { put, get, del } = require('@vercel/blob');

(async () => {
  if (!process.env.BLOB_STORE_ID && !process.env.BLOB_READ_WRITE_TOKEN) throw new Error('Private storage is not configured');
  let url;
  try {
    const content = 'Masarat private storage engineering check';
    const result = await put(`codex-health/${crypto.randomUUID()}.txt`, content, { access: 'private', contentType: 'text/plain' });
    url = result.url;
    const unsigned = await fetch(url);
    if (![401, 403, 404].includes(unsigned.status)) throw new Error('Unexpected response for an unauthenticated private read');
    const signed = await get(url, { access: 'private' });
    if (!signed || signed.statusCode !== 200 || await new Response(signed.stream).text() !== content) throw new Error('Private read failed');
    await del(url); url = undefined;
    console.log(JSON.stringify({ event: 'private_storage_verified', environment: process.env.VERCEL_ENV, unsignedHttpStatus: unsigned.status, authenticatedRead: true, temporaryObjectDeleted: true }));
  } finally { if (url) await del(url); }
})().catch(error => { console.error(JSON.stringify({ event: 'private_storage_check_failed', errorType: error.name })); process.exitCode = 1; });
