// Pure linear-time XML parser for OOXML / OpenDocument / iWork previews (no DOM, immune to XXE / Billion Laughs).

export interface XmlElement {
  name: string;
  local: string;
  attrs: Record<string, string>;
  children: XmlNode[];
}

export type XmlNode = XmlElement | string;

const MAX_XML_DEPTH = 256;
const MAX_XML_NODES = 250_000;

function localName(name: string): string {
  const idx = name.indexOf(':');
  return idx >= 0 ? name.slice(idx + 1) : name;
}

/** Decode standard XML predefined entities and numeric character references only (never custom DOCTYPE entities). */
export function decodeXmlEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(/&(#x[0-9a-fA-F]+|#X[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (match, body: string) => {
    if (body === 'amp') return '&';
    if (body === 'lt') return '<';
    if (body === 'gt') return '>';
    if (body === 'quot') return '"';
    if (body === 'apos') return "'";
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const code = Number.parseInt(body.slice(2), 16);
      return isValidXmlCodePoint(code) ? String.fromCodePoint(code) : '';
    }
    if (body.startsWith('#')) {
      const code = Number.parseInt(body.slice(1), 10);
      return isValidXmlCodePoint(code) ? String.fromCodePoint(code) : '';
    }
    return match;
  });
}

function isValidXmlCodePoint(code: number): boolean {
  return Number.isFinite(code) && code >= 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff);
}

/** Skip a `<!DOCTYPE ...>` declaration including an optional internal subset `[...]`. */
function skipDoctype(src: string, start: number): number {
  let i = start;
  let inBracket = false;
  let quote = '';
  while (i < src.length) {
    const ch = src[i]!;
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '[') {
      inBracket = true;
    } else if (ch === ']' && inBracket) {
      inBracket = false;
    } else if (ch === '>' && !inBracket) {
      return i + 1;
    }
    i++;
  }
  return src.length;
}

/** Parse an XML string into its root element, or null if malformed / empty / over safety limits. */
export function parseXml(raw: string): XmlElement | null {
  const src = raw.startsWith('\uFEFF') ? raw.slice(1) : raw;
  const len = src.length;
  let i = 0;
  let nodes = 0;
  const stack: XmlElement[] = [];
  let root: XmlElement | null = null;

  const isSpace = (c: number) => c === 32 || c === 9 || c === 10 || c === 13;

  while (i < len) {
    const lt = src.indexOf('<', i);
    if (lt < 0) {
      if (stack.length > 0 && i < len) {
        const text = decodeXmlEntities(src.slice(i));
        if (text) stack[stack.length - 1]!.children.push(text);
      }
      break;
    }

    if (lt > i && stack.length > 0) {
      const text = decodeXmlEntities(src.slice(i, lt));
      if (text) stack[stack.length - 1]!.children.push(text);
    }
    i = lt;

    // Comment
    if (src.startsWith('<!--', i)) {
      const end = src.indexOf('-->', i + 4);
      if (end < 0) return null;
      i = end + 3;
      continue;
    }
    // CDATA
    if (src.startsWith('<![CDATA[', i)) {
      const end = src.indexOf(']]>', i + 9);
      if (end < 0) return null;
      if (stack.length > 0) {
        const text = src.slice(i + 9, end);
        if (text) stack[stack.length - 1]!.children.push(text);
      }
      i = end + 3;
      continue;
    }
    // Processing instruction
    if (src.startsWith('<?', i)) {
      const end = src.indexOf('?>', i + 2);
      if (end < 0) return null;
      i = end + 2;
      continue;
    }
    // DOCTYPE or other declaration (ignored — never expands custom entities)
    if (src.startsWith('<!', i)) {
      i = skipDoctype(src, i + 2);
      continue;
    }
    // Closing tag
    if (src.startsWith('</', i)) {
      const gt = src.indexOf('>', i + 2);
      if (gt < 0) return null;
      const closeName = src.slice(i + 2, gt).trim();
      if (stack.length > 0 && stack[stack.length - 1]!.name === closeName) {
        stack.pop();
      } else {
        // Tolerate minor unclosed tags by unwinding to matching ancestor if present.
        const idx = stack.findLastIndex((el) => el.name === closeName);
        if (idx >= 0) stack.length = idx;
      }
      i = gt + 1;
      continue;
    }

    // Opening or self-closing tag
    i++; // past '<'
    const nameStart = i;
    while (i < len) {
      const c = src.charCodeAt(i);
      if (isSpace(c) || c === 47 /* / */ || c === 62 /* > */) break;
      i++;
    }
    const name = src.slice(nameStart, i);
    if (!name) return null;

    const attrs: Record<string, string> = Object.create(null) as Record<string, string>;
    let selfClosing = false;

    while (i < len) {
      while (i < len && isSpace(src.charCodeAt(i))) i++;
      if (i >= len) return null;
      const ch = src[i]!;
      if (ch === '>') {
        i++;
        break;
      }
      if (ch === '/' && src[i + 1] === '>') {
        selfClosing = true;
        i += 2;
        break;
      }

      const attrStart = i;
      while (i < len) {
        const c = src.charCodeAt(i);
        if (isSpace(c) || c === 61 /* = */ || c === 47 || c === 62) break;
        i++;
      }
      const attrName = src.slice(attrStart, i);
      // Guard against zero progress on malformed stray '/' or '=' (e.g. `<a / >` or `<a =1>`), preventing an infinite loop.
      if (!attrName) return null;
      while (i < len && isSpace(src.charCodeAt(i))) i++;
      let attrVal = '';
      if (src[i] === '=') {
        i++;
        while (i < len && isSpace(src.charCodeAt(i))) i++;
        const quote = src[i];
        if (quote === '"' || quote === "'") {
          i++;
          const valStart = i;
          const valEnd = src.indexOf(quote, i);
          if (valEnd < 0) return null;
          attrVal = decodeXmlEntities(src.slice(valStart, valEnd));
          i = valEnd + 1;
        } else {
          const valStart = i;
          while (i < len && !isSpace(src.charCodeAt(i)) && src[i] !== '>' && src[i] !== '/') i++;
          attrVal = decodeXmlEntities(src.slice(valStart, i));
        }
      }
      attrs[attrName] = attrVal;
    }

    nodes++;
    if (nodes > MAX_XML_NODES) return null;
    const el: XmlElement = { name, local: localName(name), attrs, children: [] };
    if (stack.length > 0) {
      stack[stack.length - 1]!.children.push(el);
    } else if (!root) {
      root = el;
    }
    if (!selfClosing) {
      if (stack.length >= MAX_XML_DEPTH) return null;
      stack.push(el);
    }
  }

  return root;
}

/** Direct child elements of `el`, optionally filtered by local name. */
export function xmlChildren(el: XmlElement, local?: string): XmlElement[] {
  const out: XmlElement[] = [];
  for (const child of el.children) {
    if (typeof child !== 'string' && (!local || child.local === local)) out.push(child);
  }
  return out;
}

/** First direct child element with the given local name. */
export function xmlChild(el: XmlElement, local: string): XmlElement | undefined {
  for (const child of el.children) {
    if (typeof child !== 'string' && child.local === local) return child;
  }
  return undefined;
}

/** Depth-first search for all descendant elements matching `local`. */
export function xmlAll(el: XmlElement, local: string): XmlElement[] {
  const out: XmlElement[] = [];
  const walk = (node: XmlElement) => {
    for (const child of node.children) {
      if (typeof child === 'string') continue;
      if (child.local === local) out.push(child);
      walk(child);
    }
  };
  walk(el);
  return out;
}

/** Depth-first search for the first descendant element matching `local`. */
export function xmlFind(el: XmlElement, local: string): XmlElement | undefined {
  for (const child of el.children) {
    if (typeof child === 'string') continue;
    if (child.local === local) return child;
    const nested = xmlFind(child, local);
    if (nested) return nested;
  }
  return undefined;
}

/** Plain text concatenated recursively from an element. */
export function xmlText(el: XmlElement): string {
  let out = '';
  for (const child of el.children) {
    out += typeof child === 'string' ? child : xmlText(child);
  }
  return out;
}

/** Look up an attribute by exact name first, then by local name (after `:`). */
export function xmlAttr(el: XmlElement, name: string): string | undefined {
  if (Object.prototype.hasOwnProperty.call(el.attrs, name)) return el.attrs[name];
  for (const [k, v] of Object.entries(el.attrs)) {
    const colon = k.indexOf(':');
    if (colon >= 0 && k.slice(colon + 1) === name) return v;
  }
  return undefined;
}

/**
 * Look up an OOXML relationship attribute (`r:id`, `*:id`, `r:embed`, etc.), preferring namespaced
 * attributes over unprefixed ones so `<p:sldId id="256" r:id="rId1"/>` returns `"rId1"` rather than `"256"`.
 */
export function xmlNamespacedAttr(el: XmlElement, local: string): string | undefined {
  const rPrefixed = `r:${local}`;
  if (Object.prototype.hasOwnProperty.call(el.attrs, rPrefixed)) return el.attrs[rPrefixed];
  for (const [k, v] of Object.entries(el.attrs)) {
    const colon = k.indexOf(':');
    if (colon >= 0 && k.slice(colon + 1) === local) return v;
  }
  if (Object.prototype.hasOwnProperty.call(el.attrs, local)) return el.attrs[local];
  return undefined;
}
