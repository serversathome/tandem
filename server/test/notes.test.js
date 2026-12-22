// The notes on a machine may be HTML (the community scripts' are). The page rebuilds them from
// allowed tags; these check the part that runs before the browser's parser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NOTE_TAGS, hasHtml, noteLink, splitNote } from '../../web/src/notes.js';

test('only a note with real tags is treated as HTML', () => {
  assert.equal(hasHtml("<div align='center'>\n<h2>Jellyfin LXC</h2></div>"), true);
  assert.equal(hasHtml('# Plex\n- one `<div>` tag\n\nmail <me@x.org> if 3 < 4'), false);
  assert.equal(hasHtml('```\n<div>code</div>\n```'), false);
  assert.equal(hasHtml(undefined), false);
});

test('Markdown around HTML keeps its meaning, and lists stay together', () => {
  const { html, md } = splitNote('## Box\n<b>this</b> by <root@pam>\n- one\n- two\n\n```\n<i>x</i>\n```\n\nplain');
  assert.deepEqual(md, ['## Box', '- one\n- two', '```\n<i>x</i>\n```', 'plain']);
  assert.match(html, /<b>this<\/b> by &lt;root@pam>/);
});

test('a note cannot smuggle in its own placeholder, a script tag or a dangerous link', () => {
  assert.doesNotMatch(splitNote('<b>x</b><md-part n="0"></md-part>').html, /<md-part/);
  for (const t of ['script', 'style', 'iframe', 'svg', 'form', 'object']) assert.equal(NOTE_TAGS.includes(t), false);
  assert.equal(noteLink('javascript:alert(1)'), null);
  assert.equal(noteLink(' JaVaScript:alert(1)'), null);
  assert.equal(noteLink('data:text/html,x'), null);
  assert.equal(noteLink('/api/logout'), null);
  assert.equal(noteLink('https://community-scripts.org'), 'https://community-scripts.org');
});
