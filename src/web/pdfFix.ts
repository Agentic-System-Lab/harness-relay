// A PDF as pdf.js should read it (pure, for the tests). A CJK font a PDF names without embedding it is read
// through its encoding, a CMap of Adobe's, into the character collection the font says it is of: when the
// two differ, every character comes out as another one. ReportLab, which agents often write Chinese PDFs
// with, does this for its MSung-Light (`/Encoding /UniGB-UCS2-H` with `/Ordering (CNS1)`). The encodings
// that are Unicode (UCS2, UTF16) say which collection they map into: the font's own is made that one.

/** The character collection each Unicode encoding of Adobe's maps into. */
const COLLECTIONS: Record<string, string> = { GB: 'GB1', CNS: 'CNS1', JIS: 'Japan1', KS: 'Korea1' };

/**
 * The PDF's bytes with each font's collection matched to its Unicode encoding, where the right name fits
 * in the place of the wrong one (padded with spaces, so that every byte after it stays where it was and
 * the file's cross-reference table holds); the same bytes when nothing needs it. Fonts are looked for in
 * each object written as text (not in compressed object streams).
 */
export function matchCidCollections(data: Uint8Array): Uint8Array {
  const text = new TextDecoder('latin1').decode(data);
  if (!text.includes('/Ordering')) return data;
  let out: Uint8Array | undefined;
  const objects = /\d+\s+\d+\s+obj\b([\s\S]*?)\bendobj\b/g;
  for (const object of text.matchAll(objects)) {
    const body = object[1]!;
    const encoding = /\/Encoding\s*\/Uni(GB|CNS|JIS|KS)-(?:UCS2|UTF16)-[HV]\b/.exec(body);
    if (!encoding) continue;
    const want = COLLECTIONS[encoding[1]!]!;
    for (const ordering of body.matchAll(/\/Ordering\s*\((GB1|CNS1|Japan1|Korea1)\)/g)) {
      const have = ordering[1]!;
      if (have === want || want.length > have.length) continue;
      // Where `(have)` starts in the file: the object's body, then the match in it.
      const at = object.index! + object[0].indexOf(body) + ordering.index! + ordering[0].indexOf('(');
      out ??= data.slice();
      const written = `(${want})${' '.repeat(have.length - want.length)}`;
      for (let i = 0; i < written.length; i++) out[at + i] = written.charCodeAt(i);
    }
  }
  return out ?? data;
}
