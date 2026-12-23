import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { agencies, bookings, suppliers } from '@/lib/schema';
import { getTestDb, closeTestDb, SKIP_IF_NO_DB, sql } from './test-db';
import { POST as upload } from '@/app/api/documents/upload/route';
import { GET as list } from '@/app/api/documents/route';
import { GET as download } from '@/app/api/documents/[id]/download/route';
import { DELETE as remove } from '@/app/api/documents/[id]/route';

const state = vi.hoisted(() => ({ role: 'owner', put: vi.fn(), get: vi.fn(), del: vi.fn() }));
vi.mock('@/lib/db', () => ({ get db() { return getTestDb(); } }));
vi.mock('@/lib/api-auth', async original => {
  const real = await original<typeof import('@/lib/api-auth')>();
  return { ...real, verifyAuth: async (request: Request) => {
    if (!request.headers.has('Authorization')) throw new real.ApiAuthError('Authentication required', 401);
    return { uid: 'doc-user', agencyId: request.headers.get('X-Test-Agency') ?? agency, role: state.role, permissions: null };
  } };
});
vi.mock('@vercel/blob', () => ({ put: state.put, get: state.get, del: state.del }));

const agency = 'private-doc-' + crypto.randomUUID(), foreign = agency + '-other';
const req = (path = '/api/documents?entityType=booking&entityId=' + agency, other = false, body?: FormData) => new Request('http://localhost' + path, {
  method: body ? 'POST' : 'GET', body, headers: { Authorization: 'Bearer fixture', 'X-Test-Agency': other ? foreign : agency },
});
async function add(type = 'booking', entity = agency) {
  const body = new FormData();
  body.set('file', new File(['%PDF-1.7\nfictional acceptance attachment'], 'اختبار.pdf', { type: 'application/pdf' }));
  body.set('entityType', type); body.set('entityId', entity);
  return upload(req('/api/documents/upload', false, body));
}

describe.skipIf(SKIP_IF_NO_DB)('private documents with real agency-scoped metadata', () => {
  beforeAll(async () => {
    await getTestDb().insert(agencies).values([{ id: agency, nameAr: 'اختبار المرفقات' }, { id: foreign, nameAr: 'عزل المرفقات' }]);
    await getTestDb().insert(bookings).values([{ id: agency, agencyId: agency, bookingNumber: 'DOC-1', serviceType: 'hotel' }, { id: foreign, agencyId: foreign, bookingNumber: 'DOC-OTHER', serviceType: 'hotel' }]);
    await getTestDb().insert(suppliers).values({ id: agency, agencyId: agency, nameAr: 'المورد' });
    state.put.mockImplementation(async (path: string) => ({ url: 'https://fixture.private.blob.vercel-storage.com/' + path }));
    state.get.mockImplementation(async () => ({ statusCode: 200, stream: new Response('%PDF-1.7\nfixture').body }));
    state.del.mockResolvedValue(undefined);
  });
  afterEach(async () => { vi.unstubAllEnvs(); state.role = 'owner'; state.put.mockClear(); state.get.mockClear(); state.del.mockClear(); await sql(`DELETE FROM documents WHERE agency_id='${agency}'`); });
  afterAll(async () => {
    try {
      for (const table of ['documents', 'bookings', 'suppliers']) await sql(`DELETE FROM ${table} WHERE agency_id IN ('${agency}','${foreign}')`);
      await sql(`DELETE FROM agencies WHERE id IN ('${agency}','${foreign}')`);
    } finally { await closeTestDb(); }
  });

  it('stores privately, requires authentication and agency scope on download, and deletes the same object', async () => {
    vi.stubEnv('BLOB_READ_WRITE_TOKEN', 'fixture-not-a-secret');
    const response = await add(); expect(response.status).toBe(201);
    const { document } = await response.json();
    expect(state.put.mock.calls[0]?.[2]).toMatchObject({ access: 'private' });
    expect((await (await list(req())).json()).uploadAvailable).toBe(true);
    const context = { params: { id: document.id } };
    const path = '/api/documents/' + document.id + '/download';
    expect((await download(new Request('http://localhost' + path), context)).status).toBe(401);
    expect((await download(req(path, true), context)).status).toBe(404);
    const file = await download(req(path), context);
    expect(file.status).toBe(200); expect(await file.text()).toContain('%PDF-1.7');
    expect(file.headers.get('Cache-Control')).toBe('private, no-store');
    expect(file.headers.get('Content-Disposition')).toMatch(/^attachment;/);
    expect(state.get.mock.calls[0]?.[1]).toMatchObject({ access: 'private' });
    expect((await remove(req('/api/documents/' + document.id), context)).status).toBe(200);
    expect(state.del).toHaveBeenCalledWith(document.fileUrl);
    expect((await download(req(path), context)).status).toBe(404);
  });

  it('denies cross-agency entity links and supplier documents to booking staff before any upload', async () => {
    vi.stubEnv('BLOB_READ_WRITE_TOKEN', 'fixture-not-a-secret');
    expect((await add('booking', foreign)).status).toBe(404);
    state.role = 'agent';
    expect((await add('supplier')).status).toBe(403);
    expect(state.put).not.toHaveBeenCalled();
  });

  it('reports unavailable storage explicitly and keeps metadata when storage deletion fails', async () => {
    vi.stubEnv('BLOB_STORE_ID', ''); vi.stubEnv('BLOB_READ_WRITE_TOKEN', '');
    expect((await add()).status).toBe(503);
    expect((await (await list(req())).json()).uploadAvailable).toBe(false);
    vi.stubEnv('BLOB_READ_WRITE_TOKEN', 'fixture-not-a-secret');
    const { document } = await (await add()).json();
    state.del.mockRejectedValueOnce(new Error('Storage unavailable'));
    expect((await remove(req(), { params: { id: document.id } })).status).toBe(500);
    expect((await (await list(req())).json()).documents).toHaveLength(1);
  });
});
