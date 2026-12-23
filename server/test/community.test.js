import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addExtras, makeDemoCommunity, parseScriptsPage } from '../community.js';

// The scripts page carries its data in pieces, cut anywhere, as the site's framework sends it.
const page = (data) => {
  const text = `1:["$","div",null,{"initData":${JSON.stringify(data)},"x":1}]`;
  const cut = Math.floor(text.length / 2);
  return `<html><script>self.__next_f.push([0])</script>${[text.slice(0, cut), text.slice(cut)].map((t) => `<script>self.__next_f.push([1,${JSON.stringify(t)}])</script>`).join('')}</html>`;
};
const data = {
  categories: [{ id: 'c2', name: 'Media "and" } more', sort_order: 2 }, { id: 'c1', name: 'Systems', sort_order: 1 }],
  scripts: [
    { slug: 'jellyfin', description: 'Films\n and [TV]', categories: ['c2'], script_created: '2024-05-02 00:00:00.000Z', script_updated: '2026-12-20 00:00:00.000Z', logo: 'https://cdn.jsdelivr.net/gh/selfhst/icons@main/webp/jellyfin.webp' },
    { slug: 'docker', categories: ['c1', 'c2'] },
    { slug: 'gone', categories: [], is_deleted: true },
  ],
  popularStats: [{ slug: 'jellyfin', installCount30d: 30 }, { slug: 'docker', installCount30d: 40 }],
};
test('reads categories, dates and installs from the scripts page', () => {
  const x = parseScriptsPage(page(data));
  assert.deepEqual(x.categories, ['Systems', 'Media "and" } more']);
  assert.equal(x.bySlug.has('gone'), false);
  assert.deepEqual(x.bySlug.get('jellyfin'), { description: 'Films and [TV]', categories: ['Media "and" } more'], added: Date.parse('2024-05-02T00:00:00.000Z'), updated: Date.parse('2026-12-20T00:00:00.000Z'), icon: 'jellyfin', dev: false, disabled: false });
  const items = [{ slug: 'jellyfin' }, { slug: 'docker' }, { slug: 'docker-vm' }, { slug: 'unknown' }];
  addExtras(items, x);
  assert.deepEqual(items.map((i) => [i.installs, i.rank]), [[30, 2], [40, 1], [undefined, undefined], [undefined, undefined]]);
  assert.deepEqual(items[2].categories, ['Systems', 'Media "and" } more']);
});
test('says so when the page changed or came back empty, instead of passing it off as fine', () => {
  assert.throws(() => parseScriptsPage('<html></html>'), /changed its scripts page/);
  assert.throws(() => parseScriptsPage(page({ ...data, scripts: [] })), /listed no scripts/);
});
test('the demo can be sorted every way too', async () => {
  const d = await makeDemoCommunity().ops.list();
  assert.ok(d.extras && d.categories.length > 3);
  assert.ok(d.items.every((i) => i.installs > 0 && i.added && i.updated && i.categories.length));
  assert.equal(new Set(d.items.map((i) => i.rank)).size, d.items.length);
});
