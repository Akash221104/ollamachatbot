import { spawn } from 'child_process';
import path from 'path';

export interface ParsedDocument {
  parser: string;
  parserVersion: string;
  pageCount: number;
  elements: ParsedElement[];
}

export interface ParsedElement {
  type: "heading" | "paragraph" | "table" | "list";
  page: number;
  content: any; // string for headings/paragraphs/lists, string[][] for tables
}

/**
 * Invokes the parse_pdf.py Python script to extract structural elements from a PDF.
 * Uses environment variables PYTHON_EXECUTABLE and DOCLING_SCRIPT to find the paths.
 */
export function parsePdf(pdfPath: string): Promise<ParsedDocument> {
  return new Promise((resolve, reject) => {
    // Read configuration from environment variables with fallback defaults
    const defaultPython = process.platform === 'win32'
      ? path.join(process.cwd(), 'venv', 'Scripts', 'python.exe')
      : path.join(process.cwd(), 'venv', 'bin', 'python');
    const pythonPath = process.env.PYTHON_EXECUTABLE || defaultPython;
    const scriptPath = process.env.DOCLING_SCRIPT || path.join(process.cwd(), 'scripts', 'parse_pdf.py');

    console.log(`[pdfParser] Spawning python parser: "${pythonPath}" with script "${scriptPath}" on file "${pdfPath}"`);

    const pythonProcess = spawn(pythonPath, [scriptPath, pdfPath]);

    let stdoutData = '';
    let stderrData = '';

    pythonProcess.stdout.on('data', (chunk) => {
      stdoutData += chunk.toString();
    });

    pythonProcess.stderr.on('data', (chunk) => {
      stderrData += chunk.toString();
    });

    pythonProcess.on('close', (code) => {
      if (code !== 0) {
        console.error(`[pdfParser] Process exited with code ${code}. Stderr: ${stderrData}`);
        return reject(new Error(`PDF parsing failed with code ${code}: ${stderrData.trim() || 'Unknown error'}`));
      }

      try {
        const parsed = JSON.parse(stdoutData.trim());
        if (parsed.error) {
          return reject(new Error(parsed.error));
        }

        // TS schema validation
        if (typeof parsed.parser !== 'string' || typeof parsed.page_count !== 'number' || !Array.isArray(parsed.elements)) {
          return reject(new Error('Invalid JSON structure returned by Python parser'));
        }

        // Map python snake_case to TS camelCase interface
        const result: ParsedDocument = {
          parser: parsed.parser,
          parserVersion: parsed.parser_version || 'unknown',
          pageCount: parsed.page_count,
          elements: parsed.elements.map((el: any) => ({
            type: el.type,
            page: el.page,
            content: el.content,
          }))
        };

        resolve(result);
      } catch (err: any) {
        console.error('[pdfParser] JSON parse error on output:', stdoutData);
        reject(new Error(`Failed to parse subprocess output JSON: ${err.message}`));
      }
    });

    pythonProcess.on('error', (err) => {
      console.error('[pdfParser] Process spawn error:', err);
      reject(new Error(`Failed to start Python subprocess: ${err.message}`));
    });
  });
}
