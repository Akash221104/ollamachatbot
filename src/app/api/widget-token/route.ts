import { NextResponse } from 'next/server';
import { query } from '../../../lib/db';
import { generateWidgetToken } from '../../../lib/auth';

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, X-API-Key',
    },
  });
}

export async function POST(request: Request) {
  const corsHeaders: Record<string, string> = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, X-API-Key',
  };

  try {
    // 1. Authenticate Client API Key
    const authHeader = request.headers.get('authorization') || '';
    const apiKeyHeader = request.headers.get('x-api-key') || '';
    
    let apiKey = (authHeader.startsWith('Bearer ') ? authHeader.substring(7) : authHeader).trim();
    if (!apiKey && apiKeyHeader) {
      apiKey = apiKeyHeader.trim();
    }

    if (!apiKey) {
      return NextResponse.json({ error: 'API key is required in Authorization or X-API-Key header' }, { status: 401, headers: corsHeaders });
    }

    const orgRes = await query(
      'SELECT id FROM organizations WHERE api_key = $1 AND is_active = true LIMIT 1',
      [apiKey]
    );

    if (!orgRes.rowCount || orgRes.rowCount === 0) {
      return NextResponse.json({ error: 'Unauthorized: Invalid API key' }, { status: 401, headers: corsHeaders });
    }

    const organizationId = orgRes.rows[0].id;

    // 2. Parse request body
    const body = await request.json().catch(() => ({}));
    const { tenantId, externalUserId } = body;

    if (!tenantId || !externalUserId) {
      return NextResponse.json(
        { error: 'tenantId and externalUserId are required in payload' },
        { status: 400, headers: corsHeaders }
      );
    }

    // 3. Verify tenantId in body matches the API Key's organization ID
    if (tenantId !== organizationId) {
      return NextResponse.json(
        { error: 'Forbidden: tenantId in body does not match the organization API Key' },
        { status: 403, headers: corsHeaders }
      );
    }

    // 4. Verify user exists in users table
    const userRes = await query(
      'SELECT name FROM users WHERE organization_id = $1 AND external_id = $2 AND is_active = true LIMIT 1',
      [organizationId, String(externalUserId).trim()]
    );

    if (!userRes.rowCount || userRes.rowCount === 0) {
      return NextResponse.json(
        { error: 'User mapping not found. Please sync the user first.' },
        { status: 404, headers: corsHeaders }
      );
    }

    const username = userRes.rows[0].name || 'User';

    // 5. Generate Widget Token (expiring in 10 minutes)
    const widgetToken = await generateWidgetToken({
      tenantId: organizationId,
      externalUserId: String(externalUserId).trim(),
      username
    });

    return NextResponse.json({
      widgetToken
    }, {
      status: 200,
      headers: corsHeaders
    });

  } catch (error: any) {
    console.error('[API POST Widget Token] Error:', error.message);
    return NextResponse.json(
      { error: 'Internal server error.' },
      { status: 500, headers: corsHeaders }
    );
  }
}
