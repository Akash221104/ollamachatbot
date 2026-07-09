import { NextResponse } from 'next/server';
import { query } from '../../../../lib/db';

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
      'SELECT id, name FROM organizations WHERE api_key = $1 AND is_active = true LIMIT 1',
      [apiKey]
    );

    if (!orgRes.rowCount || orgRes.rowCount === 0) {
      return NextResponse.json({ error: 'Unauthorized: Invalid API key' }, { status: 401, headers: corsHeaders });
    }

    const organizationId = orgRes.rows[0].id;

    // 2. Parse request body
    const body = await request.json().catch(() => ({}));
    const { tenantId, externalUserId, username, email } = body;

    if (!tenantId || !externalUserId || !username) {
      return NextResponse.json(
        { error: 'tenantId, externalUserId, and username are required in payload' },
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

    // 4. Upsert user in users table
    const upsertSql = `
      INSERT INTO users (name, email, password_hash, role, is_active, organization_id, external_id, created_at)
      VALUES ($3, COALESCE($4, $2 || '@external.local'), 'EXTERNAL_NO_PASSWORD', 'USER', true, $1, $2, NOW())
      ON CONFLICT (organization_id, external_id) WHERE external_id IS NOT NULL
      DO UPDATE SET name = EXCLUDED.name, email = EXCLUDED.email
      RETURNING id, organization_id, external_id, name, email, role, is_active, created_at
    `;

    const upsertRes = await query(upsertSql, [
      organizationId,
      String(externalUserId).trim(),
      username.trim(),
      email ? email.trim() : null
    ]);

    const syncedUser = upsertRes.rows[0];

    // 5. Log audit log
    await query(
      'INSERT INTO audit_logs (action, metadata) VALUES ($1, $2)',
      [
        'User Synced',
        JSON.stringify({
          tenantId: syncedUser.organization_id,
          externalUserId: syncedUser.external_id,
          username: syncedUser.name
        })
      ]
    );

    return NextResponse.json({
      success: true,
      user: syncedUser
    }, {
      status: 200,
      headers: corsHeaders
    });

  } catch (error: any) {
    console.error('[API POST Users Sync] Error:', error.message);
    return NextResponse.json(
      { error: 'Internal server error.' },
      { status: 500, headers: corsHeaders }
    );
  }
}
