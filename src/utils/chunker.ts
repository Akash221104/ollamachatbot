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
    token_count: number;
    heading_path?: string;
    [key: string]: any;
  } | null;
}

/**
 * Estimates the number of tokens in a text block.
 * Approximate rule of thumb: 1 token ≈ 4 characters or ~1.3 tokens per word.
 * This function can later be replaced with an exact tiktoken tokenizer.
 */
export function estimateTokenCount(text: string): number {
  if (!text) return 0;
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return Math.ceil(words * 1.3);
}

/**
 * Splits text into sentences based on punctuation boundaries (.!? followed by space).
 * Avoids splitting on decimal numbers (like 1.1) and common abbreviations (like Pvt., Ltd., No., Dr., etc.).
 */
export function splitIntoSentences(text: string): string[] {
  if (!text) return [];
  
  const normalized = text.replace(/\s+/g, ' ');
  const sentences: string[] = [];
  let start = 0;
  
  // Find sentence boundaries by matching punctuation followed by space
  const regex = /[.!?]\s+/g;
  let match;
  
  while ((match = regex.exec(normalized)) !== null) {
    const endIdx = match.index + 1; // Include the punctuation cell
    const sentenceCandidate = normalized.substring(start, endIdx).trim();
    
    // Check if candidate ends with a known abbreviation or single letter
    const endsWithAbbr = /\b(Mr|Mrs|Dr|Pvt|Ltd|No|Co|Corp|Inc|eg|ie|vs|v|V|Gen|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\.?$/i.test(sentenceCandidate) ||
                         /\b[A-Za-z]\.?$/i.test(sentenceCandidate);
                         
    if (endsWithAbbr) {
      // Abbreviation detected - skip splitting here
      continue;
    }
    
    sentences.push(sentenceCandidate);
    start = match.index + match[0].length;
  }
  
  const remaining = normalized.substring(start).trim();
  if (remaining) {
    sentences.push(remaining);
  }
  
  return sentences.length > 0 ? sentences : [text.trim()];
}

/**
 * Formats a 2D table grid into searchable natural language key-values.
 * Format: "Header1: Val1 | Header2: Val2 | Header3: Val3" for each row.
 */
export function formatTableToNaturalLanguage(grid: string[][]): string {
  if (!grid || grid.length === 0) return '';

  // Use first row cells as headers. Fallback to generic Col_N if empty.
  const headers = grid[0].map((h, idx) => (h || '').trim() || `Col_${idx + 1}`);
  const rows: string[] = [];

  for (let i = 1; i < grid.length; i++) {
    const row = grid[i];
    const rowPairs: string[] = [];
    for (let j = 0; j < row.length; j++) {
      const headerName = headers[j];
      const cellVal = (row[j] || '').trim();
      rowPairs.push(`${headerName}: ${cellVal}`);
    }
    rows.push(rowPairs.join(' | '));
  }

  return rows.join('\n');
}

/**
 * Backward compatibility: Segment plain text content (TXT files) into size-aware chunks.
 * Splits by double-newlines, merges small consecutive paragraphs, and splits large paragraphs on sentence boundaries.
 */
export function chunkText(content: string): string[] {
  if (!content) return [];
  const paragraphs = content.split(/\r?\n\s*\r?\n+/).map(p => p.trim()).filter(Boolean);
  const chunks: string[] = [];
  let currentChunkText = '';
  let currentTokens = 0;

  for (const para of paragraphs) {
    const paraTokens = estimateTokenCount(para);
    if (paraTokens > 600) {
      if (currentChunkText) {
        chunks.push(currentChunkText);
        currentChunkText = '';
        currentTokens = 0;
      }
      
      const sentences = splitIntoSentences(para);
      let splitChunk = '';
      let splitTokens = 0;
      for (let i = 0; i < sentences.length; i++) {
        const sentence = sentences[i];
        const sentTokens = estimateTokenCount(sentence);
        if (splitTokens + sentTokens > 500) {
          if (splitChunk) chunks.push(splitChunk);
          const prevSentence = i > 0 ? sentences[i - 1] : '';
          splitChunk = prevSentence ? `${prevSentence} ${sentence}` : sentence;
          splitTokens = estimateTokenCount(splitChunk);
        } else {
          splitChunk = splitChunk ? `${splitChunk} ${sentence}` : sentence;
          splitTokens += sentTokens;
        }
      }
      if (splitChunk) chunks.push(splitChunk);
    } else {
      if (currentTokens + paraTokens > 500) {
        if (currentChunkText) chunks.push(currentChunkText);
        currentChunkText = para;
        currentTokens = paraTokens;
      } else {
        currentChunkText = currentChunkText ? `${currentChunkText}\n\n${para}` : para;
        currentTokens += paraTokens;
      }
    }
  }

  if (currentChunkText) {
    chunks.push(currentChunkText);
  }
  return chunks;
}

/**
 * Performs Semantic + Structure + Size-Aware chunking on Docling parsed elements:
 * - Employs a dynamic Heading Stack hierarchy to build descriptive breadcrumbs (e.g. H1 > H2 > H3).
 * - Tracks and prepends current heading path to all chunks in the section.
 * - Flushes accumulator on semantic boundaries (heading changes).
 * - Converts tables into natural language and embeds them intact (combining with short preceding paragraph if fits).
 * - Groups list items, code blocks, and quotes together.
 * - Merges small paragraphs. Splits large paragraphs on abbreviation-aware sentence boundaries with carry-over overlap.
 * - Enforces size bounds (Target: 350-500 tokens, SoftMax: 600, HardMax: 700).
 */
export function chunkParsedElements(doc: ParsedDocument): IngestedChunk[] {
  const chunks: IngestedChunk[] = [];
  let chunkCounter = 0;

  let headingStack: string[] = [];
  let currentHeading: string | null = null;
  let currentHeadingPath = '';
  
  let accumulatedElements: { content: string; page: number; type: string }[] = [];
  let accumulatedTokens = 0;

  const updateHeadingPath = (newHeading: string) => {
    const clean = newHeading.trim();
    // Parse numbered headers like "17.2.1" to determine depth hierarchy
    const match = clean.match(/^(\d+(?:\.\d+)*)\b/);
    
    if (match) {
      const level = match[1].split('.').length; // e.g. "17" is 1, "17.2" is 2, "17.2.1" is 3
      headingStack = headingStack.slice(0, level - 1);
      headingStack.push(clean);
    } else {
      // Non-numbered heading. If it seems like a main title or section title, clear list
      const looksLikeMainTitle = clean.length < 50 && !/and|or|with|the|a|an/i.test(clean);
      if (looksLikeMainTitle) {
        headingStack = [clean];
      } else {
        if (headingStack.length === 0) {
          headingStack.push(clean);
        } else {
          headingStack[headingStack.length - 1] = clean;
        }
      }
    }
    currentHeading = clean;
    currentHeadingPath = headingStack.join(' > ');
  };

  const flushAccumulator = () => {
    if (accumulatedElements.length === 0) return;

    const validItems = accumulatedElements.filter(el => el.content.trim());
    if (validItems.length === 0) {
      accumulatedElements = [];
      accumulatedTokens = 0;
      return;
    }

    const mainText = validItems.map(item => item.content.trim()).join('\n\n');
    const finalChunkText = currentHeadingPath 
      ? `[Section Context: ${currentHeadingPath}]\n\n${mainText}`
      : mainText;

    const pageStart = Math.min(...validItems.map(item => item.page));
    const pageEnd = Math.max(...validItems.map(item => item.page));
    const dominantType = validItems[0].type;
    const finalTokens = estimateTokenCount(finalChunkText);

    chunks.push({
      chunk_text: finalChunkText,
      chunk_index: chunkCounter++,
      page_number: pageStart,
      heading: currentHeading,
      chunk_type: dominantType,
      metadata: {
        page_start: pageStart,
        page_end: pageEnd,
        parser: doc.parser,
        parser_version: doc.parserVersion,
        token_count: finalTokens,
        heading_path: currentHeadingPath
      }
    });

    accumulatedElements = [];
    accumulatedTokens = 0;
  };

  for (let i = 0; i < doc.elements.length; i++) {
    const el = doc.elements[i];

    if (el.type === 'heading') {
      // Heading changes represent a semantic boundary. Flush current chunk first.
      flushAccumulator();
      updateHeadingPath((el.content || '').toString());
      continue;
    }

    if (el.type === 'table') {
      const grid = el.content as string[][];
      const tableText = formatTableToNaturalLanguage(grid);
      if (!tableText) continue;

      const tableTokens = estimateTokenCount(tableText);

      // If a short explanatory paragraph immediately precedes the table,
      // combine them if it fits within the Soft Max limit (600 tokens)
      if (accumulatedElements.length > 0 && (accumulatedTokens + tableTokens <= 600)) {
        accumulatedElements.push({ content: tableText, page: el.page, type: 'table' });
        accumulatedTokens += tableTokens;
        flushAccumulator();
      } else {
        // Otherwise, flush current elements first, then create a standalone table chunk
        flushAccumulator();
        accumulatedElements.push({ content: tableText, page: el.page, type: 'table' });
        accumulatedTokens = tableTokens;
        flushAccumulator();
      }
      continue;
    }

    // For standard elements (Paragraph, List, Code, Quote)
    const textVal = (el.content || '').toString().trim();
    if (!textVal) continue;

    const elementTokens = estimateTokenCount(textVal);

    // Large paragraph rules: Split on sentence boundaries if element exceeds Hard Max
    if (elementTokens > 700) {
      flushAccumulator();

      const sentences = splitIntoSentences(textVal);
      let splitChunkContent = '';
      let splitChunkTokens = 0;
      let splitElements: { content: string; page: number; type: string }[] = [];

      for (let sIdx = 0; sIdx < sentences.length; sIdx++) {
        const sentence = sentences[sIdx];
        const sentTokens = estimateTokenCount(sentence);

        if (splitChunkTokens + sentTokens > 500) {
          if (splitElements.length > 0) {
            accumulatedElements = splitElements;
            flushAccumulator();
          }

          // Carry over the last sentence as semantic overlap
          const prevSentence = sIdx > 0 ? sentences[sIdx - 1] : '';
          splitChunkContent = prevSentence ? `${prevSentence} ${sentence}` : sentence;
          splitChunkTokens = estimateTokenCount(splitChunkContent);
          splitElements = [{ content: splitChunkContent, page: el.page, type: el.type }];
        } else {
          splitChunkContent = splitChunkContent ? `${splitChunkContent} ${sentence}` : sentence;
          splitChunkTokens += sentTokens;
          splitElements.push({ content: sentence, page: el.page, type: el.type });
        }
      }

      if (splitElements.length > 0) {
        accumulatedElements = splitElements;
        flushAccumulator();
      }
      continue;
    }

    // Size-aware paragraph merge control: start a new chunk if target size is exceeded
    if (accumulatedTokens + elementTokens > 500) {
      flushAccumulator();
    }

    accumulatedElements.push({ content: textVal, page: el.page, type: el.type });
    accumulatedTokens += elementTokens;
  }

  // Flush remaining elements
  flushAccumulator();

  return chunks;
}
