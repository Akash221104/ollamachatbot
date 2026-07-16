import sys
import json
import os
import logging

# Suppress PyTorch/transformers/huggingface and other package warnings on stdout
os.environ["HF_HUB_DISABLE_SYMLINKS_WARNING"] = "1"
# Suppress docling and standard root logging warning prints
logging.getLogger().setLevel(logging.ERROR)
logging.getLogger("docling").setLevel(logging.ERROR)
logging.getLogger("transformers").setLevel(logging.ERROR)

# Import docling dependencies
try:
    from docling.document_converter import DocumentConverter
    from docling_core.types.doc import DocItemLabel
    import docling
except ImportError as e:
    print(json.dumps({"error": f"Failed to import docling: {str(e)}"}))
    sys.exit(1)

def parse_table_cells(table_item, doc):
    """
    Pandas-free table cell extraction. Reconstructs a 2D grid/array of cells.
    """
    if not hasattr(table_item, 'data') or not hasattr(table_item.data, 'table_cells'):
        return []
    
    cells = table_item.data.table_cells
    if not cells:
        return []
        
    # Determine the maximum row and column indices
    max_row = 0
    max_col = 0
    for cell in cells:
        r = getattr(cell, 'start_row_offset_idx', getattr(cell, 'row_index', 0))
        c = getattr(cell, 'start_col_offset_idx', getattr(cell, 'col_index', 0))
        r_span = getattr(cell, 'row_span', 1)
        c_span = getattr(cell, 'col_span', 1)
        
        max_row = max(max_row, r + r_span - 1)
        max_col = max(max_col, c + c_span - 1)
        
    # Initialize a grid of empty strings
    grid = [["" for _ in range(max_col + 1)] for _ in range(max_row + 1)]
    
    # Fill the grid with cell text
    for cell in cells:
        r = getattr(cell, 'start_row_offset_idx', getattr(cell, 'row_index', 0))
        c = getattr(cell, 'start_col_offset_idx', getattr(cell, 'col_index', 0))
        r_span = getattr(cell, 'row_span', 1)
        c_span = getattr(cell, 'col_span', 1)
        text = cell.text if cell.text is not None else ""
        
        # Populate all covered cells in the grid (handles spans)
        for dr in range(r_span):
            for dc in range(c_span):
                if r + dr <= max_row and c + dc <= max_col:
                    grid[r + dr][c + dc] = text
                    
    return grid

def main():
    if len(sys.argv) < 2:
        print(json.dumps({"error": "No PDF file path provided"}))
        sys.exit(1)
        
    pdf_path = sys.argv[1]
    if not os.path.exists(pdf_path):
        print(json.dumps({"error": f"File does not exist: {pdf_path}"}))
        sys.exit(1)
        
    try:
        # Get docling version dynamically
        parser_version = getattr(docling, '__version__', '2.113.0')
        
        # Disable OCR to avoid downloading model files from external model repositories
        from docling.datamodel.base_models import InputFormat
        from docling.datamodel.pipeline_options import PdfPipelineOptions
        from docling.document_converter import PdfFormatOption
        
        pipeline_options = PdfPipelineOptions()
        pipeline_options.do_ocr = False
        pipeline_options.do_table_structure = True
        
        converter = DocumentConverter(
            format_options={
                InputFormat.PDF: PdfFormatOption(
                    pipeline_options=pipeline_options
                )
            }
        )
        result = converter.convert(pdf_path)
        doc = result.document
        
        # Total page count
        page_count = 0
        if hasattr(result, 'pages') and result.pages:
            page_count = len(result.pages)
        elif hasattr(doc, 'pages') and doc.pages:
            page_count = len(doc.pages)
            
        elements = []
        
        # Iterate over all items in the body
        for item, level in doc.iterate_items():
            # Extract page number from provenance
            page_no = 1
            if hasattr(item, 'prov') and item.prov:
                page_no = item.prov[0].page_no
                
            # Classify item labels
            label = getattr(item, 'label', None)
            if not label:
                continue
                
            # Heading labels
            if label in (DocItemLabel.TITLE, DocItemLabel.SECTION_HEADER):
                elements.append({
                    "page": page_no,
                    "type": "heading",
                    "content": item.text if hasattr(item, 'text') else ""
                })
            # List item labels
            elif label == DocItemLabel.LIST_ITEM:
                elements.append({
                    "page": page_no,
                    "type": "list",
                    "content": item.text if hasattr(item, 'text') else ""
                })
            # Table labels
            elif label == DocItemLabel.TABLE:
                table_grid = parse_table_cells(item, doc)
                elements.append({
                    "page": page_no,
                    "type": "table",
                    "content": table_grid
                })
            # Paragraph text labels (TEXT, PARAGRAPH, CAPTION, FOOTNOTE)
            elif label in (DocItemLabel.TEXT, DocItemLabel.PARAGRAPH, DocItemLabel.CAPTION, DocItemLabel.FOOTNOTE):
                elements.append({
                    "page": page_no,
                    "type": "paragraph",
                    "content": item.text if hasattr(item, 'text') else ""
                })
                
        # Output the dynamic metadata structure
        output_data = {
            "parser": "docling",
            "parser_version": parser_version,
            "page_count": page_count,
            "elements": elements
        }
        
        print(json.dumps(output_data))
        
    except Exception as e:
        print(json.dumps({"error": f"Error parsing document: {str(e)}"}))
        sys.exit(1)

if __name__ == "__main__":
    main()
