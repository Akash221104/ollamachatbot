import { NextResponse } from 'next/server';
import { query } from '../../../../lib/db';

const corsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, X-API-Key',
};

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: corsHeaders,
  });
}

export async function GET(request: Request) {
  try {
    const authHeader = request.headers.get('authorization') || '';
    const apiKeyHeader = request.headers.get('x-api-key') || '';
    
    let apiKey = (authHeader.startsWith('Bearer ') ? authHeader.substring(7) : authHeader).trim();
    if (!apiKey && apiKeyHeader) {
      apiKey = apiKeyHeader.trim();
    }

    if (!apiKey) {
      return NextResponse.json({ error: 'API key is required' }, { status: 401, headers: corsHeaders });
    }

    const orgRes = await query(
      'SELECT id, name FROM organizations WHERE api_key = $1 AND is_active = true LIMIT 1',
      [apiKey]
    );

    if (!orgRes.rowCount || orgRes.rowCount === 0) {
      return NextResponse.json({ error: 'Invalid API key' }, { status: 401, headers: corsHeaders });
    }

    return NextResponse.json({
      tenantId: orgRes.rows[0].id,
      name: orgRes.rows[0].name
    }, {
      status: 200,
      headers: corsHeaders
    });

  } catch (error: any) {
    console.error('[API GET Tenant Info] Error:', error.message);
    return NextResponse.json(
      { error: 'Internal server error.' },
      { status: 500, headers: corsHeaders }
    );
  }
}
