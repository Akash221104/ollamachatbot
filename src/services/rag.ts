import { query, getClient } from '../lib/db';
import { getEmbedding } from './ollama';
import { chunkText } from '../utils/chunker';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export interface ChunkRecord {
  text: string;
  similarity: number;
  filename: string;
  chunkIndex: number;
}

export interface IngestResult {
  documentId: number;
  status: 'inserted' | 'skipped';
}

/**
 * Computes SHA-256 hash of document buffer or text.
 */
export function generateSHA256(content: string | Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

/**
 * Enqueues a document upload into the platform.
 * Saves the file to a partitioned uploads directory, creates database records in PENDING status,
 * and creates a queued entry in the processing_jobs table.
 */
export async function ingestDocument(
  filename: string,
  fileContent: string | Buffer,
  mimeType: string,
  uploadedBy: string | null = null
): Promise<IngestResult> {
  // Validate uploadedBy user ID against users table to prevent FK constraint violations
  let validUploadedBy: string | null = null;
  const isUuid = typeof uploadedBy === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(uploadedBy);
  
  if (isUuid) {
    try {
      const userCheck = await query('SELECT id FROM users WHERE id = $1', [uploadedBy]);
      if (userCheck.rowCount && userCheck.rowCount > 0) {
        validUploadedBy = uploadedBy;
      } else {
        console.warn(`[RAG] User ID "${uploadedBy}" not found in users table. Setting uploaded_by to null.`);
      }
    } catch (err: any) {
      console.warn(`[RAG] Error checking uploadedBy user ID "${uploadedBy}": ${err.message}. Setting uploaded_by to null.`);
    }
  } else if (uploadedBy) {
    console.warn(`[RAG] Invalid non-UUID uploadedBy format "${uploadedBy}". Setting uploaded_by to null.`);
  }

  const isBuffer = Buffer.isBuffer(fileContent);
  const hash = generateSHA256(fileContent);
  const fileSize = isBuffer ? fileContent.length : Buffer.byteLength(fileContent, 'utf8');

  // 1. Check if a document with the same hash, size, and mime type exists
  const existingByHash = await query(
    'SELECT id, filename FROM documents WHERE file_hash = $1 AND file_size = $2 AND mime_type = $3',
    [hash, fileSize, mimeType]
  );
  if (existingByHash.rowCount && existingByHash.rowCount > 0) {
    console.log(`[RAG] Duplicate content detected for "${filename}" (matches existing document ID: ${existingByHash.rows[0].id}). Skipping.`);
    const existingId = existingByHash.rows[0].id;
    // Ensure it's assigned to the user if validUploadedBy is provided
    if (validUploadedBy) {
      try {
        await query(
          'INSERT INTO user_documents (user_id, document_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
          [validUploadedBy, existingId]
        );
      } catch (err: any) {
        console.warn(`[RAG] Failed to assign existing doc to user: ${err.message}`);
      }
    }
    return { documentId: existingId, status: 'skipped' };
  }

  // 2. Partition uploads folder structure by Date (uploads/YYYY/MM/)
  const now = new Date();
  const year = now.getFullYear().toString();
  const month = (now.getMonth() + 1).toString().padStart(2, '0');
  const relativeDir = path.join('uploads', year, month);
  const absoluteDir = path.join(process.cwd(), relativeDir);
  
  if (!fs.existsSync(absoluteDir)) {
    fs.mkdirSync(absoluteDir, { recursive: true });
  }

  // Generate unique UUID name to prevent collisions on disk
  const fileUuid = crypto.randomUUID();
  const extension = path.extname(filename);
  const storageFilename = `${fileUuid}${extension}`;
  const filePath = path.join(absoluteDir, storageFilename);

  // Write file to disk
  if (isBuffer) {
    fs.writeFileSync(filePath, fileContent);
  } else {
    fs.writeFileSync(filePath, fileContent as string, 'utf8');
  }

  // 3. Create document record with PENDING embedding status
  let documentId: number;
  try {
    const insertDocRes = await query(
      `INSERT INTO documents (filename, file_path, file_hash, file_size, mime_type, status, embedding_status, uploaded_by)
       VALUES ($1, $2, $3, $4, $5, 'ACTIVE', 'PENDING', $6) RETURNING id`,
      [filename, filePath, hash, fileSize, mimeType, validUploadedBy]
    );
    documentId = insertDocRes.rows[0].id;
  } catch (err: any) {
    if (err.message && err.message.includes('documents_uploaded_by_fkey')) {
      console.warn('[RAG] Fallback: FK constraint documents_uploaded_by_fkey caught. Retrying insert with uploaded_by = NULL.');
      validUploadedBy = null;
      const fallbackRes = await query(
        `INSERT INTO documents (filename, file_path, file_hash, file_size, mime_type, status, embedding_status, uploaded_by)
         VALUES ($1, $2, $3, $4, $5, 'ACTIVE', 'PENDING', NULL) RETURNING id`,
        [filename, filePath, hash, fileSize, mimeType]
      );
      documentId = fallbackRes.rows[0].id;
    } else {
      throw err;
    }
  }

  // 4. Assign document to the uploader if provided
  if (validUploadedBy) {
    try {
      await query(
        'INSERT INTO user_documents (user_id, document_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [validUploadedBy, documentId]
      );
    } catch (err: any) {
      console.warn(`[RAG] Failed to map user_documents: ${err.message}`);
    }
  }

  // 5. Enqueue in processing_jobs table
  await query(
    'INSERT INTO processing_jobs (document_id, status) VALUES ($1, \'QUEUED\')',
    [documentId]
  );

  console.log(`[RAG] Document "${filename}" enqueued successfully with ID ${documentId}.`);
  return { documentId, status: 'inserted' };
}

/**
 * Core processing pipeline, executed solely by the background queue worker.
 * Handles PDF parsing with Docling, plain text processing, batch embeddings, and batch inserts.
 */
export async function processDocumentJob(documentId: number): Promise<void> {
  const startTime = Date.now();
  
  // 1. Retrieve document details
  const docQuery = await query(
    'SELECT id, filename, file_path, mime_type, uploaded_by FROM documents WHERE id = $1',
    [documentId]
  );
  if (!docQuery.rowCount || docQuery.rowCount === 0) {
    throw new Error(`Document with ID ${documentId} not found`);
  }

  const { filename, file_path, mime_type } = docQuery.rows[0];

  // Resolve active AI experiment configuration dynamically
  const configQuery = await query(
    'SELECT * FROM rag_experiment_configs WHERE is_active = true LIMIT 1'
  );
  const activeConfig = configQuery.rowCount && configQuery.rowCount > 0 ? configQuery.rows[0] : null;

  const embeddingModel = activeConfig?.embedding_model || process.env.OLLAMA_EMBEDDING_MODEL || 'bge-m3';
  const chunkingStrategy = activeConfig?.chunking_strategy || 'semantic_size_aware';
  const chunkTargetTokens = activeConfig?.chunk_target_tokens || 450;
  const chunkOverlap = activeConfig?.chunk_overlap || 'sentence';
  
  let chunks: any[] = [];
  let pageCount = 1;
  let parserName = 'plain-text';
  let parserVer = 'n/a';

  let parsingTime = 0;
  let chunkingTime = 0;
  let embeddingTime = 0;
  let dbInsertTime = 0;

  console.log(`[RAG Worker] Starting ingestion process for document ID ${documentId}: "${filename}" (Config: ${activeConfig?.name || 'Default'})`);

  // Helper function to update granular status
  const updateStatus = async (status: string, errMessage: string | null = null) => {
    await query(
      'UPDATE documents SET embedding_status = $1 WHERE id = $2',
      [status, documentId]
    );
    if (status === 'COMPLETED' || status === 'FAILED') {
      await query(
        'UPDATE documents SET processed_at = NOW(), last_error = $1 WHERE id = $2',
        [errMessage, documentId]
      );
    }
  };

  // 2. Parse & Chunker Phase
  const isPdf = mime_type === 'application/pdf' || filename.toLowerCase().endsWith('.pdf');
  
  if (isPdf) {
    await updateStatus('PARSING');
    const parseStart = Date.now();
    const { parsePdf } = await import('../lib/pdfParser');
    const parsedDoc = await parsePdf(file_path);
    parsingTime = Date.now() - parseStart;
    
    await updateStatus('CHUNKING');
    const chunkStart = Date.now();
    const { chunkParsedElements } = await import('../utils/chunker');
    chunks = chunkParsedElements(parsedDoc);
    chunkingTime = Date.now() - chunkStart;

    pageCount = parsedDoc.pageCount;
    parserName = parsedDoc.parser;
    parserVer = parsedDoc.parserVersion;
  } else {
    // Plain text processing
    await updateStatus('CHUNKING');
    const chunkStart = Date.now();
    const textContent = fs.readFileSync(file_path, 'utf8');
    const { chunkText } = await import('../utils/chunker');
    const rawTextChunks = chunkText(textContent);
    
    chunks = rawTextChunks.map((text, idx) => ({
      chunk_text: text,
      chunk_index: idx,
      page_number: 1,
      heading: null,
      chunk_type: 'paragraph',
      metadata: {
        page_start: 1,
        page_end: 1,
        parser: 'plain-text',
        parser_version: '1.0',
        token_count: estimateTokenCount(text)
      }
    }));
    chunkingTime = Date.now() - chunkStart;
  }

  // Helper import for token estimation of fallback text elements
  const { estimateTokenCount } = await import('../utils/chunker');

  if (chunks.length === 0) {
    throw new Error('No extractable text found.');
  }

  // 3. Batch Embeddings Generation Phase
  await updateStatus('EMBEDDING (0%)');
  const embedStart = Date.now();
  const { getEmbeddings } = await import('./ollama');
  const chunkTexts = chunks.map(c => c.chunk_text);
  const embStartTime = Date.now();
  const embeddings = await getEmbeddings(chunkTexts, embeddingModel, async (current, total) => {
    const percent = Math.round((current / total) * 100);
    const elapsedMs = Date.now() - embStartTime;
    const msPerChunk = elapsedMs / current;
    const remainingChunks = total - current;
    const remainingMs = remainingChunks * msPerChunk;
    const remainingSecs = Math.ceil(remainingMs / 1000);
    
    let timeLabel = '';
    if (remainingSecs > 0) {
      if (remainingSecs >= 60) {
        const mins = Math.floor(remainingSecs / 60);
        const secs = remainingSecs % 60;
        timeLabel = ` - ~${mins}m ${secs}s left`;
      } else {
        timeLabel = ` - ~${remainingSecs}s left`;
      }
    }
    
    await updateStatus(`EMBEDDING (${percent}%${timeLabel})`);
  });
  embeddingTime = Date.now() - embedStart;

  if (embeddings.length !== chunks.length) {
    throw new Error(`Embedding count mismatch. Generated ${embeddings.length} but expected ${chunks.length}.`);
  }

  // 4. Batch Ingest & Telemetry Saving Phase
  await updateStatus('SAVING');
  const dbInsertStart = Date.now();
  const client = await getClient();
  
  try {
    await client.query('BEGIN');
    
    // Clear any existing embeddings to prevent duplicates on retries
    await client.query('DELETE FROM embeddings WHERE document_id = $1', [documentId]);

    // Build parameterized batch insert statement
    const valuePlaceholders: string[] = [];
    const values: any[] = [];
    let paramCounter = 1;

    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      const emb = embeddings[i];
      const vectorStr = '[' + emb.join(',') + ']';
      const metadataStr = chunk.metadata ? JSON.stringify(chunk.metadata) : null;

      valuePlaceholders.push(`($${paramCounter}, $${paramCounter+1}, $${paramCounter+2}, $${paramCounter+3}::vector, $${paramCounter+4}, $${paramCounter+5}, $${paramCounter+6}, $${paramCounter+7})`);
      values.push(
        documentId,
        chunk.chunk_index,
        chunk.chunk_text,
        vectorStr,
        chunk.page_number,
        chunk.heading,
        chunk.chunk_type,
        metadataStr
      );
      paramCounter += 8;
    }

    const insertSql = `
      INSERT INTO embeddings (document_id, chunk_index, chunk_text, embedding, page_number, heading, chunk_type, metadata)
      VALUES ${valuePlaceholders.join(',')}
    `;
    await client.query(insertSql, values);

    // Save Legacy Metrics to keep dashboard backwards-compatible
    const processTime = Date.now() - startTime;
    await client.query(
      `INSERT INTO document_metrics (document_id, page_count, chunk_count, processing_time_ms, embedding_model, parser)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (document_id) DO UPDATE
       SET page_count = EXCLUDED.page_count,
           chunk_count = EXCLUDED.chunk_count,
           processing_time_ms = EXCLUDED.processing_time_ms,
           embedding_model = EXCLUDED.embedding_model,
           parser = EXCLUDED.parser`,
      [documentId, pageCount, chunks.length, processTime, embeddingModel, `${parserName}@${parserVer}`]
    );

    await client.query('COMMIT');
    dbInsertTime = Date.now() - dbInsertStart;

    // Log rich granular document ingestion telemetry
    const tokenCounts = chunks.map(c => c.metadata?.token_count || 0);
    const avgTokens = tokenCounts.length ? Math.round(tokenCounts.reduce((a, b) => a + b, 0) / tokenCounts.length) : 0;
    const maxTokens = tokenCounts.length ? Math.max(...tokenCounts) : 0;
    const minTokens = tokenCounts.length ? Math.min(...tokenCounts) : 0;

    await query(`
      INSERT INTO document_ingestion_telemetry (
        document_id, embedding_model, chunking_strategy, chunk_target_tokens, chunk_overlap,
        parser_name, parser_version, total_pages, total_chunks, avg_chunk_tokens, max_chunk_tokens, min_chunk_tokens,
        parsing_time_ms, chunking_time_ms, embedding_time_ms, db_insert_time_ms, total_processing_time_ms
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
    `, [
      documentId, embeddingModel, chunkingStrategy, chunkTargetTokens, chunkOverlap,
      parserName, parserVer, pageCount, chunks.length, avgTokens, maxTokens, minTokens,
      parsingTime, chunkingTime, embeddingTime, dbInsertTime, processTime
    ]);
    
    // Set status to COMPLETED
    await updateStatus('COMPLETED');
    console.log(`[RAG Worker] Successfully ingested "${filename}" with ${chunks.length} chunks.`);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Permanently deletes a document, removing files from disk and triggering SQL cascades.
 */
export async function deleteDocument(documentId: number): Promise<boolean> {
  const docQuery = await query('SELECT file_path FROM documents WHERE id = $1', [documentId]);
  if (!docQuery.rowCount || docQuery.rowCount === 0) {
    return false;
  }

  const { file_path } = docQuery.rows[0];
  
  // 1. Delete from database (triggers ON DELETE CASCADE for embeddings & user_documents)
  const res = await query('DELETE FROM documents WHERE id = $1', [documentId]);
  
  // 2. Delete file from local disk if it exists
  try {
    if (fs.existsSync(file_path)) {
      fs.unlinkSync(file_path);
    }
  } catch (err: any) {
    console.warn(`[RAG] Failed to delete physical file at "${file_path}":`, err.message);
  }

  return (res.rowCount && res.rowCount > 0) || false;
}
