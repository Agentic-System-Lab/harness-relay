'use strict';
// A small, valid PDF, written as text (every byte ASCII): pages of lines in Helvetica, for the fakes'
// `e2e:pdf` directive and the specs that preview a PDF. Its cross-reference table is counted from the
// bytes, as a reader checks it.

/** A string as a PDF literal: its backslashes and parentheses escaped. */
function literal(text) {
  return '(' + String(text).replace(/[\\()]/g, '\\$&') + ')';
}

/** A PDF of these pages, each a list of lines from the top of a US Letter page. */
function samplePdf(pages) {
  const objects = [];
  const add = (body) => {
    objects.push(body);
    return objects.length;
  };
  const catalog = add('');
  const pagesId = add('');
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const kids = pages.map((lines) => {
    const text = lines.map((line, i) => `${i ? '0 -28 Td ' : ''}${literal(line)} Tj`).join('\n');
    const stream = `BT /F1 18 Tf 72 720 Td\n${text}\nET`;
    const content = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    return add(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`,
    );
  });
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  let out = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return out;
}

/** What `e2e:pdf` writes: a report of two pages, three lines on the first. */
const SAMPLE_PAGES = [['Quarterly summary', 'Revenue up 12% on last quarter', 'Next: hire two engineers'], ['Appendix: the numbers']];

module.exports = { samplePdf, SAMPLE_PAGES };
