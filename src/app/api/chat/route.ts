import { NextResponse } from 'next/server';
import { getSession, verifyWidgetToken } from '../../../lib/auth';
import { query } from '../../../lib/db';
import { searchUserChunks } from '../../../lib/rag';
import { 
  getOllamaModel, 
  makeOllamaRequestStream,
  makeOllamaRequest, 
  getOllamaKeepAlive 
} from '../../../services/ollama';
import { runAutoEvaluation } from '../../../services/evaluator';

// Minimum cosine similarity (0.0–1.0) for retrieved chunks. Override with RAG_SIMILARITY_THRESHOLD env var.
const SIMILARITY_THRESHOLD = parseFloat(process.env.RAG_SIMILARITY_THRESHOLD || '0.3');

const corsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With',
};

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: corsHeaders,
  });
}

export async function POST(request: Request) {
  try {
    // 1. Authenticate Request
    const authHeader = request.headers.get('authorization') || '';
    let tenantId: string | null = null;
    let externalUserId: string | null = null;
    let internalUserId: string | null = null;
    let isWidgetChat = false;

    if (authHeader.startsWith('Bearer ')) {
      const widgetToken = authHeader.substring(7).trim();
      const decoded = await verifyWidgetToken(widgetToken);
      if (!decoded) {
        return NextResponse.json({ error: 'Unauthorized: Invalid or expired widget token' }, { status: 401, headers: corsHeaders });
      }
      tenantId = decoded.tenantId;
      externalUserId = decoded.externalUserId;
      isWidgetChat = true;
    } else {
      // Authenticate internal admin user from cookie session
      const session = await getSession(request);
      if (!session) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders });
      }
      internalUserId = session.userId;
    }    const body = await request.json().catch(() => ({}));
    const { message, model: requestedModel } = body;

    if (!message || !message.trim()) {
      return NextResponse.json({ error: 'Message is required.' }, { status: 400, headers: corsHeaders });
    }

    const startTime = Date.now();
    let chunks: any[] = [];

    // Resolve active AI experiment configuration dynamically
    const configQuery = await query(
      'SELECT * FROM rag_experiment_configs WHERE is_active = true LIMIT 1'
    );
    const activeConfig = configQuery.rowCount && configQuery.rowCount > 0 ? configQuery.rows[0] : null;

    const embeddingModel = activeConfig?.embedding_model || process.env.OLLAMA_EMBEDDING_MODEL || 'bge-m3';
    const chunkingStrategy = activeConfig?.chunking_strategy || 'semantic_size_aware';
    const topK = activeConfig?.top_k || 5;

    let embeddingTime = 0;
    let retrievalTime = 0;
    let generationTime = 0;

    const { getEmbedding } = await import('../../../services/ollama');

    // 2. Vector Search Scoped to User's Documents
    if (isWidgetChat) {
      const embedStart = Date.now();
      const queryEmbedding = await getEmbedding(message, embeddingModel);
      embeddingTime = Date.now() - embedStart;
      const vectorStr = '[' + queryEmbedding.join(',') + ']';

      const retrieveStart = Date.now();
      const userRes = await query(
        'SELECT id FROM users WHERE organization_id = $1 AND external_id = $2 AND is_active = true LIMIT 1',
        [tenantId, String(externalUserId).trim()]
      );

      if (!userRes.rowCount || userRes.rowCount === 0) {
        chunks = [];
      } else {
        const userUuid = userRes.rows[0].id;
        const sql = `
          SELECT e.chunk_text, e.document_id, d.filename, e.page_number, e.heading, e.chunk_type,
                 (1 - (e.embedding <=> $2::vector)) AS similarity
          FROM embeddings e
          JOIN documents d ON d.id = e.document_id
          JOIN user_documents ud ON ud.document_id = e.document_id
          WHERE ud.user_id = $1 AND d.status = 'ACTIVE'
            AND (1 - (e.embedding <=> $2::vector)) >= $3
          ORDER BY e.embedding <=> $2::vector ASC
          LIMIT $4
        `;
        const result = await query(sql, [userUuid, vectorStr, SIMILARITY_THRESHOLD, topK]);
        chunks = result.rows;
      }
      retrievalTime = Date.now() - retrieveStart;
    } else {
      const embedStart = Date.now();
      const queryEmbedding = await getEmbedding(message, embeddingModel);
      embeddingTime = Date.now() - embedStart;
      const vectorStr = '[' + queryEmbedding.join(',') + ']';

      const retrieveStart = Date.now();
      const sql = `
        SELECT e.chunk_text, e.document_id, d.filename, e.page_number, e.heading, e.chunk_type,
               (1 - (e.embedding <=> $2::vector)) AS similarity
        FROM embeddings e
        JOIN documents d ON d.id = e.document_id
        JOIN user_documents ud ON ud.document_id = e.document_id
        WHERE ud.user_id = $1 AND d.status = 'ACTIVE'
          AND (1 - (e.embedding <=> $2::vector)) >= $4
        ORDER BY e.embedding <=> $2::vector ASC
        LIMIT $3
      `;
      const result = await query(sql, [internalUserId, vectorStr, topK, SIMILARITY_THRESHOLD]);
      chunks = result.rows;
      retrievalTime = Date.now() - retrieveStart;
    }

    // 3. If no chunks found (or all below similarity threshold), return a helpful fallback
    const acceptHeader = request.headers.get('accept') || '';
    const isEventStream = acceptHeader.includes('text/event-stream');

    if (chunks.length === 0) {
      console.log(`[RAG] No chunks met the similarity threshold (${SIMILARITY_THRESHOLD}). Returning no-context fallback.`);
      
      const fallbackMsg = "I'm sorry, I'm unable to provide information on that topic. Please ask questions related to our documentation only.";
      
      // Log fallback query
      query(`
        INSERT INTO rag_query_logs (
          user_query, bot_response, selected_model, embedding_model, chunking_strategy, top_k, retrieved_chunks,
          embedding_time_ms, retrieval_time_ms, generation_time_ms, total_latency_ms, prompt_tokens, completion_tokens
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
      `, [
        message, fallbackMsg, requestedModel || 'n/a', embeddingModel, chunkingStrategy, topK, '[]',
        embeddingTime, retrievalTime, 0, Date.now() - startTime, 0, 0
      ]).catch(err => console.error('[Telemetry Error] Failed to log fallback query:', err.message));

      if (isEventStream) {
        const responseStream = new ReadableStream({
          async start(streamController) {
            try {
              const escapedContent = JSON.stringify(fallbackMsg);
              streamController.enqueue(new TextEncoder().encode(`data: ${escapedContent}\n\n`));

              const responseTime = Date.now() - startTime;
              const metaEvent = { done: true, sources: [], responseTime };
              streamController.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(metaEvent)}\n\n`));
              streamController.close();
            } catch (err) {
              streamController.error(err);
            }
          }
        });

        return new Response(responseStream, {
          headers: {
            ...corsHeaders,
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive',
          }
        });
      }

      return NextResponse.json({
        answer: fallbackMsg,
        sources: [],
        responseTime: Date.now() - startTime,
        noContext: true
      }, { headers: corsHeaders });
    }

    // 4. Fetch chatbot settings
    const settingsRes = await query(
      'SELECT name, system_prompt, selected_model FROM chatbot_settings WHERE is_active = true LIMIT 1'
    );
    const systemPrompt = settingsRes.rowCount && settingsRes.rowCount > 0
      ? settingsRes.rows[0].system_prompt
      : 'You are an enterprise AI assistant. Answer only using the provided context. If information is unavailable, clearly state that the answer is not available.';
    const selectedModel = settingsRes.rowCount && settingsRes.rowCount > 0
      ? settingsRes.rows[0].selected_model
      : null;

    // 5. Build prompt
    const contextText = chunks.map((c: any) => c.chunk_text).join('\n\n');
    const finalSystemPrompt = `${systemPrompt}\n\nCONTEXT:\n${contextText}`;

    const model = requestedModel || activeConfig?.llm_model || await getOllamaModel(selectedModel);
    const ollamaMessages = [
      { role: 'system', content: finalSystemPrompt },
      { role: 'user', content: message }
    ];

    const sources = Array.from(new Set(chunks.map((c: any) => c.filename))) as string[];

    // 6. Handle Server-Sent Events (SSE) streaming if requested
    if (isEventStream) {
      const controller = new AbortController();
      const ollamaResponseStream = await makeOllamaRequestStream('/api/chat', {
        model: model,
        messages: ollamaMessages,
        stream: true,
        keep_alive: getOllamaKeepAlive(),
        options: {
          temperature: 0.1,
          num_ctx: 4096
        }
      }, controller.signal);

      const responseStream = new ReadableStream({
        async start(streamController) {
          try {
            let rawBuffer = '';
            let completeResponseText = '';
            let promptTokens = 0;
            let completionTokens = 0;

            for await (const chunk of ollamaResponseStream as any) {
              rawBuffer += chunk.toString('utf8');
              const lines = rawBuffer.split('\n');
              rawBuffer = lines.pop() || '';

              for (const line of lines) {
                if (!line.trim()) continue;
                try {
                  const parsed = JSON.parse(line);
                  const content = parsed.message?.content || '';
                  if (content) {
                    completeResponseText += content;
                    const escapedContent = JSON.stringify(content);
                    streamController.enqueue(new TextEncoder().encode(`data: ${escapedContent}\n\n`));
                  }
                  if (parsed.prompt_eval_count) promptTokens = parsed.prompt_eval_count;
                  if (parsed.eval_count) completionTokens = parsed.eval_count;
                } catch (e) {}
              }
            }

            if (rawBuffer.trim()) {
              try {
                const parsed = JSON.parse(rawBuffer);
                const content = parsed.message?.content || '';
                if (content) {
                  completeResponseText += content;
                  const escapedContent = JSON.stringify(content);
                  streamController.enqueue(new TextEncoder().encode(`data: ${escapedContent}\n\n`));
                }
                if (parsed.prompt_eval_count) promptTokens = parsed.prompt_eval_count;
                if (parsed.eval_count) completionTokens = parsed.eval_count;
              } catch (e) {}
            }

            // Send final metadata event
            const responseTime = Date.now() - startTime;
            const metaEvent = { done: true, sources, responseTime };
            streamController.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(metaEvent)}\n\n`));
            
            streamController.close();

            // Log telemetry log row in background
            const totalLatency = Date.now() - startTime;
            const generationTime = totalLatency - embeddingTime - retrievalTime;

            query(`
              INSERT INTO rag_query_logs (
                user_query, bot_response, selected_model, embedding_model, chunking_strategy, top_k, retrieved_chunks,
                embedding_time_ms, retrieval_time_ms, generation_time_ms, total_latency_ms, prompt_tokens, completion_tokens
              ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
              RETURNING id
            `, [
              message, completeResponseText, model, embeddingModel, chunkingStrategy, topK, JSON.stringify(chunks),
              embeddingTime, retrievalTime, generationTime, totalLatency, promptTokens, completionTokens
            ]).then((insertRes) => {
              if (insertRes.rowCount && insertRes.rowCount > 0) {
                runAutoEvaluation(insertRes.rows[0].id, message, completeResponseText, chunks);
              }
            }).catch(err => console.error('[Telemetry Error] Failed to log query stream:', err.message));

          } catch (streamError) {
            streamController.error(streamError);
          }
        }
      });

      return new Response(responseStream, {
        headers: {
          ...corsHeaders,
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          'Connection': 'keep-alive',
        }
      });
    }

    // 7. Non-streaming standard JSON response
    const genStart = Date.now();
    const ollamaResponse = await makeOllamaRequest('/api/chat', {
      model: model,
      messages: ollamaMessages,
      stream: false,
      keep_alive: getOllamaKeepAlive(),
      options: {
        temperature: 0.1,
        num_ctx: 4096
      }
    });
    generationTime = Date.now() - genStart;

    const answer = ollamaResponse.message?.content || 'No response generated.';
    const responseTime = Date.now() - startTime;
    const promptTokens = ollamaResponse.prompt_eval_count || 0;
    const completionTokens = ollamaResponse.eval_count || 0;

    // Log telemetry logs
    query(`
      INSERT INTO rag_query_logs (
        user_query, bot_response, selected_model, embedding_model, chunking_strategy, top_k, retrieved_chunks,
        embedding_time_ms, retrieval_time_ms, generation_time_ms, total_latency_ms, prompt_tokens, completion_tokens
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
      RETURNING id
    `, [
      message, answer, model, embeddingModel, chunkingStrategy, topK, JSON.stringify(chunks),
      embeddingTime, retrievalTime, generationTime, responseTime, promptTokens, completionTokens
    ]).then((insertRes) => {
      if (insertRes.rowCount && insertRes.rowCount > 0) {
        runAutoEvaluation(insertRes.rows[0].id, message, answer, chunks);
      }
    }).catch(err => console.error('[Telemetry Error] Failed to log query json:', err.message));

    return NextResponse.json({
      answer,
      sources,
      responseTime
    }, { headers: corsHeaders });

  } catch (error: any) {
    console.error('[API Chat Error]:', error.message);
    return NextResponse.json(
      { error: 'Internal server error.' },
      { status: 500, headers: corsHeaders }
    );
  }
}
