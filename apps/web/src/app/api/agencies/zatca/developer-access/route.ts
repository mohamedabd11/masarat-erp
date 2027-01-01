import { NextResponse } from 'next/server';
import { handleApiError, verifyAuth } from '@/lib/api-auth';
import { zatcaDeveloperAccess } from '@/lib/zatca-developer-access';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const {agencyId, role} = await verifyAuth(request);
    return NextResponse.json(zatcaDeveloperAccess(agencyId, role), {
      headers: {'Cache-Control': 'private, no-store', Vary: 'Authorization'},
    });
  } catch (error) {
    return handleApiError(error, 'zatca_developer_access_failed');
  }
}
