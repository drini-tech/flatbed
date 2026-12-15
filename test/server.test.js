import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../src/node/server.js';

let server;
let base;

before(async () => {
  server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

test('the root redirects to the app and the app page is served', async () => {
  const r = await fetch(`${base}/`, { redirect: 'manual' });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), '/web/');
  const page = await fetch(`${base}/web/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
  assert.match(await page.text(), /<title>Flatbed<\/title>/);
});

test('shared modules are served as JavaScript, Node-only modules are not', async () => {
  const js = await fetch(`${base}/src/pipeline.js`);
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /text\/javascript/);
  for (const path of ['/src/node/png.js', '/src/node/server.js', '/src/node/']) {
    assert.equal((await fetch(`${base}${path}`)).status, 404, path);
  }
});

test('paths outside the app folders are refused', async () => {
  for (const path of ['/package.json', '/web/../package.json', '/web/%2e%2e/package.json', '/src/..%2fpackage.json', '/web/%00x.js', '/test/cli.test.js']) {
    const r = await fetch(`${base}${path}`);
    assert.equal(r.status, 404, path);
  }
  assert.equal((await fetch(`${base}/web/%E0%A4%A`)).status, 400);
  assert.equal((await fetch(`${base}/web/`, { method: 'POST' })).status, 405);
});

test('every module the browser needs is served', async () => {
  const seen = new Set();
  const queue = ['/web/app.js', '/web/worker.js'];
  while (queue.length) {
    const path = queue.shift();
    if (seen.has(path)) continue;
    seen.add(path);
    const r = await fetch(`${base}${path}`);
    assert.equal(r.status, 200, path);
    const text = await r.text();
    for (const m of text.matchAll(/from '(\.{1,2}\/[^']+)'/g)) queue.push(new URL(m[1], `${base}${path}`).pathname);
  }
  assert.ok(seen.has('/src/detect.js') && seen.has('/src/pdf.js'));
});
