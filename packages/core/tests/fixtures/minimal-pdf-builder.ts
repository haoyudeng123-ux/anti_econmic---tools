export interface MinimalPdfTextBlock {
  text: string;
  x?: number;
  y?: number;
  fontSize?: number;
}

export interface MinimalPdfPageSpec {
  lines?: string[];
  blocks?: MinimalPdfTextBlock[];
  width?: number;
  height?: number;
}

function escapePdfLiteralString(input: string): string {
  return input
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function encodePdfHexStringUtf16Be(input: string): string {
  const bytes: number[] = [0xfe, 0xff];
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    bytes.push((code >> 8) & 0xff, code & 0xff);
  }
  return `<${bytes.map((b) => b.toString(16).padStart(2, '0')).join('')}>`;
}

function isPureAscii(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) > 0x7f) return false;
  }
  return true;
}

/**
 * 纯 TypeScript 最小合法多页 PDF 构造器（无外部依赖 / 无外部脚本）。
 * 支持：单栏英文文本页、指定 X/Y 坐标文本块（可用于双栏布局测试）、以及无文本层的扫描件模拟页。
 */
export function buildMinimalPdfBuffer(pages: MinimalPdfPageSpec[]): Uint8Array {
  const safePages = pages.length > 0 ? pages : [{ lines: [] }];
  const objects: Array<{ id: number; body: string }> = [];

  // 1: Catalog, 2: Pages, 3: Helvetica Font
  const catalogId = 1;
  const pagesId = 2;
  const fontId = 3;

  const pageIds: number[] = [];
  let nextId = 4;

  for (let idx = 0; idx < safePages.length; idx += 1) {
    const spec = safePages[idx];
    const width = spec.width ?? 612;
    const height = spec.height ?? 792;
    const pageId = nextId++;
    const contentId = nextId++;
    pageIds.push(pageId);

    const blocks: MinimalPdfTextBlock[] = [];
    if (spec.blocks && spec.blocks.length > 0) {
      blocks.push(...spec.blocks);
    } else if (spec.lines && spec.lines.length > 0) {
      spec.lines.forEach((line, lineIdx) => {
        blocks.push({
          text: line,
          x: 72,
          y: height - 72 - lineIdx * 20,
          fontSize: 12,
        });
      });
    }

    const streamOps: string[] = [];
    for (const block of blocks) {
      const x = block.x ?? 72;
      const y = block.y ?? height - 72;
      const fontSize = block.fontSize ?? 12;
      const encodedText = isPureAscii(block.text)
        ? `(${escapePdfLiteralString(block.text)})`
        : encodePdfHexStringUtf16Be(block.text);

      streamOps.push(
        `BT /F1 ${fontSize} Tf 1 0 0 1 ${x} ${y} Tm ${encodedText} Tj ET`
      );
    }

    const contentStream = streamOps.join('\n');
    const contentLen = Buffer.byteLength(contentStream, 'latin1');

    objects.push({
      id: pageId,
      body: `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    });

    objects.push({
      id: contentId,
      body: `<< /Length ${contentLen} >>\nstream\n${contentStream}\nendstream`,
    });
  }

  objects.unshift(
    {
      id: catalogId,
      body: `<< /Type /Catalog /Pages ${pagesId} 0 R >>`,
    },
    {
      id: pagesId,
      body: `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`,
    },
    {
      id: fontId,
      body: `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>`,
    }
  );

  objects.sort((a, b) => a.id - b.id);

  const chunks: string[] = ['%PDF-1.4\n'];
  let byteOffset = Buffer.byteLength(chunks[0], 'latin1');
  const offsets: number[] = [0];

  for (const obj of objects) {
    offsets[obj.id] = byteOffset;
    const serialized = `${obj.id} 0 obj\n${obj.body}\nendobj\n`;
    chunks.push(serialized);
    byteOffset += Buffer.byteLength(serialized, 'latin1');
  }

  const xrefOffset = byteOffset;
  const totalObjects = objects.length + 1;
  chunks.push(`xref\n0 ${totalObjects}\n`);
  chunks.push('0000000000 65535 f \n');
  for (let id = 1; id < totalObjects; id += 1) {
    const off = String(offsets[id] ?? 0).padStart(10, '0');
    chunks.push(`${off} 00000 n \n`);
  }
  chunks.push(`trailer\n<< /Size ${totalObjects} /Root ${catalogId} 0 R >>\n`);
  chunks.push(`startxref\n${xrefOffset}\n%%EOF\n`);

  return new Uint8Array(Buffer.from(chunks.join(''), 'latin1'));
}
