import { query } from './db';

// Minimum cosine similarity score (0.0 - 1.0) required for a chunk to be included in RAG context.
// Lower values = more permissive (risk: irrelevant context), higher = stricter (risk: missing info).
const DEFAULT_SIMILARITY_THRESHOLD = parseFloat(process.env.RAG_SIMILARITY_THRESHOLD || '0.3');

/**
 * Searches similarity vector chunks in the embeddings table,
 * restricted strictly to documents assigned to the specified user.
 * Only returns chunks with a cosine similarity above the threshold.
 */
export async function searchUserChunks(
  queryText: string,
  userId: string,
  topK: number = 5,
  minSimilarity: number = DEFAULT_SIMILARITY_THRESHOLD
): Promise<any[]> {
  // Import dynamically to preserve load order of env variables
  const { getEmbedding } = await import('../services/ollama');
  const embeddingModel = process.env.OLLAMA_EMBEDDING_MODEL || 'bge-m3';
  
  const queryEmbedding = await getEmbedding(queryText, embeddingModel);
  const vectorStr = '[' + queryEmbedding.join(',') + ']';

  // 1 - (embedding <=> vector) converts cosine distance to cosine similarity (0=unrelated, 1=identical)
  const sql = `
    SELECT e.chunk_text, e.document_id, d.filename,
           (1 - (e.embedding <=> $2::vector)) AS similarity
    FROM embeddings e
    JOIN documents d ON d.id = e.document_id
    JOIN user_documents ud ON ud.document_id = e.document_id
    WHERE ud.user_id = $1 AND d.status = 'ACTIVE'
      AND (1 - (e.embedding <=> $2::vector)) >= $4
    ORDER BY e.embedding <=> $2::vector ASC
    LIMIT $3
  `;

  const result = await query(sql, [userId, vectorStr, topK, minSimilarity]);
  console.log(`[RAG] Query returned ${result.rowCount} chunks above similarity threshold ${minSimilarity}`);
  return result.rows;
}
