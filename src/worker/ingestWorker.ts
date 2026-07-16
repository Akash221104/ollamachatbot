import path from 'path';
import fs from 'fs';
import { query } from '../lib/db';
import { processDocumentJob } from '../services/rag';

// Load environment variables from .env.local
function loadEnvLocal() {
  const envPath = path.join(process.cwd(), '.env.local');
  if (fs.existsSync(envPath)) {
    const content = fs.readFileSync(envPath, 'utf8');
    const lines = content.split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const index = trimmed.indexOf('=');
      if (index > 0) {
        const key = trimmed.slice(0, index).trim();
        const value = trimmed.slice(index + 1).trim();
        process.env[key] = value;
      }
    }
  }
}

loadEnvLocal();

const POLL_INTERVAL_MS = 2000;
let isRunning = true;

async function pollQueue() {
  while (isRunning) {
    try {
      // 1. Concurrency-safe atomic claim using Postgres FOR UPDATE SKIP LOCKED
      const sql = `
        UPDATE processing_jobs
        SET status = 'PROCESSING', started_at = NOW(), attempts = attempts + 1
        WHERE id = (
          SELECT id
          FROM processing_jobs
          WHERE status = 'QUEUED' AND attempts < 3
          ORDER BY created_at ASC
          FOR UPDATE SKIP LOCKED
          LIMIT 1
        )
        RETURNING id, document_id, attempts;
      `;
      
      const res = await query(sql, []);
      
      if (res.rowCount && res.rowCount > 0) {
        const job = res.rows[0];
        console.log(`[Worker] Found enqueued job ${job.id} for document ${job.document_id} (Attempt ${job.attempts})`);
        
        try {
          // Process the document
          await processDocumentJob(job.document_id);
          
          // Mark job as completed
          await query(
            "UPDATE processing_jobs SET status = 'COMPLETED', finished_at = NOW() WHERE id = $1",
            [job.id]
          );
        } catch (err: any) {
          console.error(`[Worker Error] Job ${job.id} failed:`, err.message);
          
          // Mark job as failed or return to queue for retries
          const failStatus = job.attempts >= 3 ? 'FAILED' : 'QUEUED';
          await query(
            "UPDATE processing_jobs SET status = $1, last_error = $2, finished_at = NOW() WHERE id = $3",
            [failStatus, err.message || 'Unknown processing error', job.id]
          );
          
          // Also set the main document status to FAILED if attempts are exhausted
          if (failStatus === 'FAILED') {
            await query(
              "UPDATE documents SET embedding_status = 'FAILED', last_error = $1 WHERE id = $2",
              [err.message || 'Unknown processing error', job.document_id]
            );
          } else {
            // Keep main document status PENDING so UI knows it's waiting for retry
            await query(
              "UPDATE documents SET embedding_status = 'PENDING', last_error = $1 WHERE id = $2",
              [err.message || 'Job failed, scheduling retry', job.document_id]
            );
          }
        }
      } else {
        // No jobs, sleep
        await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS));
      }
    } catch (e: any) {
      console.error('[Worker Error] Exception in poll loop:', e.message);
      await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS));
    }
  }
}

// Graceful shutdown handlers
process.on('SIGINT', () => {
  console.log('[Worker] SIGINT received. Shutting down worker...');
  isRunning = false;
});

process.on('SIGTERM', () => {
  console.log('[Worker] SIGTERM received. Shutting down worker...');
  isRunning = false;
});

console.log('[Worker] Document Ingestion Worker started. Polling for QUEUED jobs...');
pollQueue();
