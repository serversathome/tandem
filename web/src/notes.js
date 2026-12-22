// Notes can hold HTML as well as Markdown (Proxmox allows both, and the community scripts
// write theirs in HTML). This prepares such a note for the browser's own HTML parser; what
// comes out of the parser is rebuilt from a short list of allowed tags in ui.jsx (Md), so
// nothing from a note is ever inserted into the page as raw HTML.

export const NOTE_TAGS = ['a', 'b', 'blockquote', 'br', 'center', 'code', 'del', 'details', 'div', 'em', 'font', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img', 'kbd', 'li', 'ol', 'p', 'pre', 's', 'small', 'span', 'strong', 'sub', 'summary', 'sup', 'table', 'tbody', 'td', 'th', 'thead', 'tr', 'u', 'ul'];
// read by the parser so that their contents can be thrown away with them
const DROP_TAGS = ['script', 'style', 'iframe', 'object', 'embed', 'svg', 'math', 'template', 'noscript', 'title', 'textarea', 'select', 'button', 'form', 'input'];
const known = `(?:${[...NOTE_TAGS, ...DROP_TAGS].join('|')})(?=[\\s/>])`;
const HAS_TAG = new RegExp(`</?${known}[^>]*>|<!--`, 'i');
const STRAY = new RegExp(`<(?!/?${known}|!--)`, 'gi');
const MD_BLOCK = /^(#{1,6}\s|\s*([-*+]|\d+[.)])\s+)/;

const noCode = (t) => t.replace(/`[^`\n]*`/g, '');
export const hasHtml = (text) => HAS_TAG.test(noCode(String(text || '').replace(/^```[\s\S]*?^```/gm, '')));

// -> { html, md }: the note as HTML, with each run of plain Markdown taken out and left
// as <md-part n="0">, to be drawn by the Markdown renderer.
export function splitNote(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const md = [];
  let html = '';
  let chunk = [];
  const part = (t) => {
    if (t.trim()) html += `<md-part n="${md.push(t) - 1}"></md-part>\n`;
  };
  const flush = () => {
    const t = chunk.join('\n');
    if (!HAS_TAG.test(noCode(t))) part(t);
    else {
      let run = [];
      const endRun = () => { part(run.join('\n')); run = []; };
      for (const l of chunk) {
        if (MD_BLOCK.test(l) && !HAS_TAG.test(noCode(l))) { run.push(l); continue; }
        endRun();
        html += `${l.replace(/`[^`]*`/g, (c) => c.replace(/&/g, '&amp;').replace(/</g, '&lt;')).replace(STRAY, '&lt;')}\n`;
      }
      endRun();
    }
    chunk = [];
  };
  for (let i = 0; i < lines.length; i++) {
    if (/^```/.test(lines[i])) {
      flush();
      const buf = [lines[i++]];
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      part([...buf, '```'].join('\n'));
    } else if (!lines[i].trim()) flush();
    else chunk.push(lines[i]);
  }
  flush();
  return { html, md };
}

// Where a link in a note may go. Anything else (javascript:, data:, relative) is left as text.
export const noteLink = (href) => (/^(https?:\/\/|mailto:)[^\s]+$/i.test(String(href || '').trim()) ? String(href).trim() : null);
