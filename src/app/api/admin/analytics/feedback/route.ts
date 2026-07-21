import { NextResponse } from 'next/server';
import { getSession } from '../../../../../lib/auth';
import { query } from '../../../../../lib/db';

const corsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: corsHeaders });
}

export async function POST(request: Request) {
  try {
    const session = await getSession(request);
    if (!session || session.role !== 'ADMIN') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders });
    }

    const body = await request.json().catch(() => ({}));
    const { 
      logId, 
      relevance_score, 
      accuracy_score, 
      completeness_score, 
      hallucination_score, 
      context_quality_score, 
      overall_rating, 
      feedback_notes 
    } = body;

    if (!logId) {
      return NextResponse.json({ error: 'Log ID is required.' }, { status: 400, headers: corsHeaders });
    }

    const res = await query(`
      UPDATE rag_query_logs 
      SET 
        relevance_score = $1,
        accuracy_score = $2,
        completeness_score = $3,
        hallucination_score = $4,
        context_quality_score = $5,
        overall_rating = $6,
        feedback_notes = $7
      WHERE id = $8
      RETURNING id
    `, [
      relevance_score ? parseInt(relevance_score, 10) : null,
      accuracy_score ? parseInt(accuracy_score, 10) : null,
      completeness_score ? parseInt(completeness_score, 10) : null,
      hallucination_score ? parseInt(hallucination_score, 10) : null,
      context_quality_score ? parseInt(context_quality_score, 10) : null,
      overall_rating ? parseInt(overall_rating, 10) : null,
      feedback_notes || null,
      logId
    ]);

    if (!res.rowCount) {
      return NextResponse.json({ error: 'Query log entry not found.' }, { status: 404, headers: corsHeaders });
    }

    return NextResponse.json({ success: true, logId }, { headers: corsHeaders });

  } catch (error: any) {
    console.error('[API Feedback POST Error]:', error.message);
    return NextResponse.json({ error: 'Internal server error.' }, { status: 500, headers: corsHeaders });
  }
}
