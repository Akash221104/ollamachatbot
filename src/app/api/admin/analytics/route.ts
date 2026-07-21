import { NextResponse } from 'next/server';
import { getSession } from '../../../../lib/auth';
import { query } from '../../../../lib/db';

const corsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: corsHeaders });
}

export async function GET(request: Request) {
  try {
    // 1. Authenticate Admin User
    const session = await getSession(request);
    if (!session || session.role !== 'ADMIN') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders });
    }

    // 2. Aggregate Document Stats
    const docStatsRes = await query(`
      SELECT 
        COUNT(*) as total_docs,
        SUM(CASE WHEN status = 'ACTIVE' THEN 1 ELSE 0 END) as active_docs,
        SUM(CASE WHEN embedding_status = 'FAILED' THEN 1 ELSE 0 END) as failed_docs,
        SUM(CASE WHEN embedding_status = 'COMPLETED' THEN 1 ELSE 0 END) as completed_docs,
        SUM(CASE WHEN embedding_status IN ('PENDING', 'PROCESSING', 'PARSING', 'CHUNKING', 'EMBEDDING', 'SAVING') THEN 1 ELSE 0 END) as processing_docs
      FROM documents
    `);
    const docStats = docStatsRes.rows[0];

    const telemetryStatsRes = await query(`
      SELECT 
        COALESCE(SUM(total_pages), 0) as total_pages,
        COALESCE(SUM(total_chunks), 0) as total_chunks,
        COALESCE(AVG(avg_chunk_tokens), 0) as avg_chunk_tokens,
        COALESCE(MAX(max_chunk_tokens), 0) as max_chunk_tokens,
        COALESCE(MIN(min_chunk_tokens), 0) as min_chunk_tokens
      FROM document_ingestion_telemetry
    `);
    const telemetryStats = telemetryStatsRes.rows[0];

    // 3. Aggregate Chunk Type Distributions
    const chunkTypeRes = await query(`
      SELECT chunk_type, COUNT(*) as count
      FROM embeddings
      GROUP BY chunk_type
    `);
    const chunkTypes = chunkTypeRes.rows;

    // 4. Aggregate Embedding Stats (Ingestion Telemetry)
    const embeddingStatsRes = await query(`
      SELECT 
        embedding_model,
        COUNT(*) as success_count,
        COALESCE(AVG(embedding_time_ms), 0) as avg_embedding_time_ms,
        MAX(total_chunks) as largest_batch_chunks
      FROM document_ingestion_telemetry
      GROUP BY embedding_model
    `);
    const embeddingStats = embeddingStatsRes.rows;

    // 5. Aggregate LLM Performance Stats
    const llmStatsRes = await query(`
      SELECT 
        selected_model as llm_name,
        COUNT(*) as query_count,
        COALESCE(AVG(generation_time_ms), 0) as avg_generation_time_ms,
        COALESCE(AVG(total_latency_ms), 0) as avg_total_latency_ms,
        SUM(prompt_tokens) as total_prompt_tokens,
        SUM(completion_tokens) as total_completion_tokens,
        COALESCE(AVG(prompt_tokens + completion_tokens), 0) as avg_context_size
      FROM rag_query_logs
      GROUP BY selected_model
    `);
    const llmStats = llmStatsRes.rows;

    // 6. Aggregate Chunking Strategy Comparisons
    const chunkingCompareRes = await query(`
      SELECT 
        rag_query_logs.chunking_strategy,
        COUNT(*) as eval_queries,
        COALESCE(AVG(total_latency_ms), 0) as avg_latency_ms,
        COALESCE(AVG(relevance_score), 0) as avg_relevance,
        COALESCE(AVG(accuracy_score), 0) as avg_accuracy,
        COALESCE(AVG(overall_rating), 0) as avg_rating
      FROM rag_query_logs
      LEFT JOIN document_ingestion_telemetry ON document_ingestion_telemetry.embedding_model = rag_query_logs.embedding_model
      GROUP BY rag_query_logs.chunking_strategy
    `);
    const chunkingComparisons = chunkingCompareRes.rows;

    // 7. Fetch Recent Query Logs (last 15 items)
    const queryLogsRes = await query(`
      SELECT 
        id, user_query, bot_response, selected_model, embedding_model, chunking_strategy, top_k,
        total_latency_ms, relevance_score, accuracy_score, completeness_score, hallucination_score, 
        context_quality_score, overall_rating, feedback_notes, created_at
      FROM rag_query_logs
      ORDER BY created_at DESC
      LIMIT 15
    `);
    const queryLogs = queryLogsRes.rows;

    // 8. Fetch AI Experiment Configurations
    const configsRes = await query(`
      SELECT id, name, embedding_model, llm_model, chunking_strategy, chunk_target_tokens, chunk_overlap, top_k, is_active
      FROM rag_experiment_configs
      ORDER BY id ASC
    `);
    const configurations = configsRes.rows;

    return NextResponse.json({
      documents: {
        total: parseInt(docStats.total_docs || '0'),
        active: parseInt(docStats.active_docs || '0'),
        failed: parseInt(docStats.failed_docs || '0'),
        completed: parseInt(docStats.completed_docs || '0'),
        processing: parseInt(docStats.processing_docs || '0'),
        pages: parseInt(telemetryStats.total_pages || '0'),
        chunks: parseInt(telemetryStats.total_chunks || '0'),
        avg_chunk_size: Math.round(parseFloat(telemetryStats.avg_chunk_tokens || '0')),
        max_chunk_size: parseInt(telemetryStats.max_chunk_tokens || '0'),
        min_chunk_size: parseInt(telemetryStats.min_chunk_tokens || '0')
      },
      chunkTypes,
      embeddingStats,
      llmStats,
      chunkingComparisons,
      queryLogs,
      configurations
    }, { headers: corsHeaders });

  } catch (error: any) {
    console.error('[API Admin Analytics Error]:', error.message);
    return NextResponse.json({ error: 'Internal server error.' }, { status: 500, headers: corsHeaders });
  }
}

export async function POST(request: Request) {
  try {
    const session = await getSession(request);
    if (!session || session.role !== 'ADMIN') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders });
    }

    const body = await request.json().catch(() => ({}));
    const { action, configId, name, embedding_model, llm_model, chunking_strategy, chunk_target_tokens, chunk_overlap, top_k } = body;

    if (action === 'toggle_active') {
      if (!configId) {
        return NextResponse.json({ error: 'Configuration ID is required.' }, { status: 400, headers: corsHeaders });
      }

      // Deactivate all configurations
      await query('UPDATE rag_experiment_configs SET is_active = false');
      
      // Activate the selected one
      const res = await query(
        'UPDATE rag_experiment_configs SET is_active = true WHERE id = $1 RETURNING id, name',
        [configId]
      );

      if (!res.rowCount) {
        return NextResponse.json({ error: 'Configuration not found.' }, { status: 404, headers: corsHeaders });
      }

      return NextResponse.json({ success: true, activeConfig: res.rows[0] }, { headers: corsHeaders });
    }

    if (action === 'create') {
      if (!name || !embedding_model || !llm_model) {
        return NextResponse.json({ error: 'Missing required configuration parameters.' }, { status: 400, headers: corsHeaders });
      }

      const res = await query(`
        INSERT INTO rag_experiment_configs (
          name, embedding_model, llm_model, chunking_strategy, chunk_target_tokens, chunk_overlap, top_k, is_active
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, false)
        RETURNING id, name
      `, [
        name, embedding_model, llm_model,
        chunking_strategy || 'semantic_size_aware',
        parseInt(chunk_target_tokens || '450', 10),
        chunk_overlap || 'sentence',
        parseInt(top_k || '5', 10)
      ]);

      return NextResponse.json({ success: true, config: res.rows[0] }, { headers: corsHeaders });
    }

    if (action === 'delete') {
      if (!configId) {
        return NextResponse.json({ error: 'Configuration ID is required.' }, { status: 400, headers: corsHeaders });
      }

      const checkActive = await query('SELECT is_active FROM rag_experiment_configs WHERE id = $1', [configId]);
      if (checkActive.rowCount && checkActive.rows[0].is_active) {
        return NextResponse.json({ error: 'Cannot delete the active configuration.' }, { status: 400, headers: corsHeaders });
      }

      await query('DELETE FROM rag_experiment_configs WHERE id = $1', [configId]);
      return NextResponse.json({ success: true }, { headers: corsHeaders });
    }

    return NextResponse.json({ error: 'Invalid action.' }, { status: 400, headers: corsHeaders });

  } catch (error: any) {
    console.error('[API Admin Analytics POST Error]:', error.message);
    return NextResponse.json({ error: 'Internal server error.' }, { status: 500, headers: corsHeaders });
  }
}
