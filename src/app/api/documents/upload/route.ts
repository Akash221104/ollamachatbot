import { NextResponse } from 'next/server';
import { getSession } from '../../../../lib/auth';
import { query } from '../../../../lib/db';
import { ingestDocument } from '../../../../services/rag';

export async function POST(request: Request) {
  try {
    const session = await getSession(request);
    if (!session || session.role !== 'ADMIN') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const formData = await request.formData();
    const file = formData.get('file') as File | null;

    if (!file) {
      return NextResponse.json({ error: 'No file provided' }, { status: 400 });
    }

    const filenameLower = file.name.toLowerCase();
    const isPdf = filenameLower.endsWith('.pdf');
    const isTxt = filenameLower.endsWith('.txt');

    if (!isPdf && !isTxt) {
      return NextResponse.json(
        { error: 'Only .txt and .pdf files are supported' },
        { status: 400 }
      );
    }

    // Validate MIME type to prevent malicious renames
    const mimeType = file.type;
    const allowedMimeTypes = ['application/pdf', 'text/plain'];
    if (mimeType && mimeType !== '') {
      if (!allowedMimeTypes.includes(mimeType)) {
        return NextResponse.json(
          { error: `Invalid file MIME type: ${mimeType}. Only text/plain and application/pdf are allowed.` },
          { status: 400 }
        );
      }
    }

    // Read file into Buffer
    const arrayBuffer = await file.arrayBuffer();
    const fileBuffer = Buffer.from(arrayBuffer);
    const resolvedMime = mimeType || (isPdf ? 'application/pdf' : 'text/plain');

    // Check if session.userId exists in users table
    let validUserId: string | null = null;
    if (session.userId) {
      try {
        const uCheck = await query('SELECT id FROM users WHERE id = $1', [session.userId]);
        if (uCheck.rowCount && uCheck.rowCount > 0) {
          validUserId = session.userId;
        }
      } catch (_) {}
    }

    // Perform ingestion (saving to disk, database entry & queueing)
    const result = await ingestDocument(file.name, fileBuffer, resolvedMime, validUserId);

    if (result.status === 'skipped') {
      return NextResponse.json(
        { error: 'Document already exists' },
        { status: 409 }
      );
    }

    // Fetch the inserted document details to return
    const docQuery = await query(
      'SELECT id, filename, file_path, file_hash, status, embedding_status, uploaded_by, created_at FROM documents WHERE id = $1',
      [result.documentId]
    );
    const docRecord = docQuery.rows[0];

    // Log document upload audit
    try {
      await query(
        'INSERT INTO audit_logs (user_id, action, metadata) VALUES ($1, $2, $3)',
        [
          validUserId,
          'Document Uploaded',
          JSON.stringify({ filename: file.name, status: 'QUEUED' })
        ]
      );
    } catch (auditErr: any) {
      console.warn('[API Document Upload] Audit log failed (non-fatal):', auditErr.message);
    }

    // Return HTTP 202 Accepted
    return NextResponse.json({ document: docRecord }, { status: 202 });
  } catch (error: any) {
    console.error('[API Document Upload] Error:', error.message);
    return NextResponse.json(
      { error: error.message || 'Internal server error during document processing.' },
      { status: 500 }
    );
  }
}
