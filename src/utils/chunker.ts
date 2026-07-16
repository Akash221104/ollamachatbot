import { ParsedDocument } from '../lib/pdfParser';

export interface IngestedChunk {
  chunk_text: string;
  chunk_index: number;
  page_number: number | null;
  heading: string | null;
  chunk_type: string | null;
  metadata: {
    page_start: number;
    page_end: number;
    parser: string;
    parser_version: string;
    [key: string]: any;
  } | null;
}

/**
 * Segment text content into paragraph-based chunks.
 * Splits on double-newlines/blank lines, trims whitespace, and filters out empty lines.
 */
export function chunkText(content: string): string[] {
  return content
    .split(/\n\s*\n+/)
    .map(chunk => chunk.trim())
    .filter(Boolean);
}

/**
 * Reconstructs natural language from a 2D table grid representation.
 * Format: "Header1: Val1 | Header2: Val2 | Header3: Val3" for each row.
 */
export function formatTableAsNaturalLanguage(grid: string[][]): string {
  if (!grid || grid.length === 0) return '';
  
  // First row is typically the headers
  const headers = grid[0].map(h => (h || '').trim());
  const rowsText: string[] = [];

  for (let i = 1; i < grid.length; i++) {
    const row = grid[i];
    const rowPairs: string[] = [];
    for (let j = 0; j < row.length; j++) {
      const headerName = headers[j] || `Col_${j + 1}`;
      const cellVal = (row[j] || '').trim();
      rowPairs.push(`${headerName}: ${cellVal}`);
    }
    rowsText.push(rowPairs.join(' | '));
  }

  return rowsText.join('\n\n');
}

/**
 * Performs semantic hierarchy chunking on elements parsed by Docling:
 * - Paragraphs, lists, and tables become chunks.
 * - Current heading context is tracked and prepended to chunks to preserve structure.
 * - Tables are parsed into natural language.
 * - Page start/end and parser versions are included in the metadata.
 */
export function chunkParsedElements(doc: ParsedDocument): IngestedChunk[] {
  const chunks: IngestedChunk[] = [];
  let currentHeading: string | null = null;
  let chunkCounter = 0;

  for (let i = 0; i < doc.elements.length; i++) {
    const el = doc.elements[i];

    if (el.type === 'heading') {
      currentHeading = (el.content || '').toString().trim();
      // Keep headings for hierarchy context, but don't output a separate chunk
      continue;
    }

    let chunkText = '';
    let chunkType = el.type;

    if (el.type === 'table') {
      // Reconstruct table as natural language rows
      const grid = el.content as string[][];
      const tableText = formatTableAsNaturalLanguage(grid);
      if (!tableText) continue;
      chunkText = tableText;
    } else {
      // For paragraphs and list items
      const textVal = (el.content || '').toString().trim();
      if (!textVal) continue;
      chunkText = textVal;
    }

    // Prepend heading context if available
    const finalChunkText = currentHeading 
      ? `${currentHeading}\n${chunkText}` 
      : chunkText;

    chunks.push({
      chunk_text: finalChunkText,
      chunk_index: chunkCounter++,
      page_number: el.page,
      heading: currentHeading,
      chunk_type: chunkType,
      metadata: {
        page_start: el.page,
        page_end: el.page,
        parser: doc.parser,
        parser_version: doc.parserVersion
      }
    });
  }

  // If there are zero non-heading chunks but we had a heading, output the heading itself as a chunk
  if (chunks.length === 0 && currentHeading) {
    chunks.push({
      chunk_text: currentHeading,
      chunk_index: 0,
      page_number: doc.elements[0]?.page || 1,
      heading: currentHeading,
      chunk_type: 'paragraph',
      metadata: {
        page_start: doc.elements[0]?.page || 1,
        page_end: doc.elements[0]?.page || 1,
        parser: doc.parser,
        parser_version: doc.parserVersion
      }
    });
  }

  return chunks;
}
