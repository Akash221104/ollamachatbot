import { NextResponse } from 'next/server';
import { getSession } from '../../../../../lib/auth';
import { query } from '../../../../../lib/db';
import { 
  getEmbedding, 
  makeOllamaRequest, 
  getOllamaKeepAlive 
} from '../../../../../services/ollama';

const corsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: corsHeaders });
}

async function runPipeline(
  queryText: string,
  embeddingModel: string,
  llmModel: string,
  topK: number,
  userId: string
) {
  const pipelineStart = Date.now();
  let embeddingTime = 0;
  let retrievalTime = 0;
  let generationTime = 0;

  // 1. Generate embedding
  const embedStart = Date.now();
  const queryEmbedding = await getEmbedding(queryText, embeddingModel);
  embeddingTime = Date.now() - embedStart;

  const vectorStr = '[' + queryEmbedding.join(',') + ']';

  // 2. Retrieve chunks (scoped to user's assigned active documents)
  const retrieveStart = Date.now();
  const sql = `
    SELECT e.chunk_text, e.document_id, d.filename, e.page_number, e.heading, e.chunk_type,
           (1 - (e.embedding <=> $2::vector)) AS similarity
    FROM embeddings e
    JOIN documents d ON d.id = e.document_id
    JOIN user_documents ud ON ud.document_id = e.document_id
    WHERE ud.user_id = $1 AND d.status = 'ACTIVE'
    ORDER BY e.embedding <=> $2::vector ASC
    LIMIT $3
  `;
  const dbRes = await query(sql, [userId, vectorStr, topK]);
  retrievalTime = Date.now() - retrieveStart;
  const chunks = dbRes.rows;

  if (chunks.length === 0) {
    const fallbackAnswer = "I'm sorry, I'm unable to provide information on that topic. Please ask questions related to our documentation only.";
    return {
      answer: fallbackAnswer,
      chunks: [],
      embeddingTime,
      retrievalTime,
      generationTime: 0,
      totalLatency: Date.now() - pipelineStart
    };
  }

  // 3. Build Prompt & LLM Generate
  const contextText = chunks.map((c: any) => c.chunk_text).join('\n\n');
  const systemPrompt = `You are a helpful AI assistant. Answer the user's question using ONLY the provided context. If the answer is not present, respond with exactly: "I'm sorry, I'm unable to provide information on that topic. Please ask questions related to our documentation only."\n\nCONTEXT:\n${contextText}`;

  const genStart = Date.now();
  const ollamaResponse = await makeOllamaRequest('/api/chat', {
    model: llmModel,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: queryText }
    ],
    stream: false,
    keep_alive: getOllamaKeepAlive(),
    options: {
      temperature: 0.1,
      num_ctx: 4096
    }
  });
  generationTime = Date.now() - genStart;

  const answer = ollamaResponse.message?.content || 'No response generated.';

  return {
    answer,
    chunks: chunks.map((c: any) => ({
      chunk_text: c.chunk_text,
      filename: c.filename,
      page_number: c.page_number,
      heading: c.heading,
      similarity: parseFloat(c.similarity)
    })),
    embeddingTime,
    retrievalTime,
    generationTime,
    totalLatency: Date.now() - pipelineStart
  };
}

export async function POST(request: Request) {
  try {
    const session = await getSession(request);
    if (!session || session.role !== 'ADMIN') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders });
    }

    const body = await request.json().catch(() => ({}));
    const { queryText, configA, configB } = body;

    if (!queryText || !queryText.trim() || !configA || !configB) {
      return NextResponse.json({ error: 'Query text and both configurations are required.' }, { status: 400, headers: corsHeaders });
    }

    // Run both pipelines in parallel
    const [resultA, resultB] = await Promise.all([
      runPipeline(
        queryText,
        configA.embedding_model || 'bge-m3',
        configA.llm_model || 'qwen3:14b',
        parseInt(configA.top_k || '5', 10),
        session.userId
      ),
      runPipeline(
        queryText,
        configB.embedding_model || 'bge-m3',
        configB.llm_model || 'qwen3:14b',
        parseInt(configB.top_k || '5', 10),
        session.userId
      )
    ]);

    return NextResponse.json({
      success: true,
      resultA,
      resultB
    }, { headers: corsHeaders });

  } catch (error: any) {
    console.error('[API A/B Test Error]:', error.message);
    return NextResponse.json({ error: 'Internal server error.' }, { status: 500, headers: corsHeaders });
  }
}
