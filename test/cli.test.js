import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePng } from '../src/node/png.js';
import { cornerError } from '../src/metrics.js';

const CLI = fileURLToPath(new URL('../bin/flatbed.js', import.meta.url));
let dir;

const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'flatbed-test-'));
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
});

test('gen writes photos, flat pages and answers', () => {
  const r = run('gen', '--out', dir, '--count', '2', '--size', '480x640', '--seed', '3');
  assert.equal(r.status, 0, r.stderr);
  for (const name of ['easy-3-001', 'easy-3-002']) {
    const photo = decodePng(readFileSync(join(dir, `${name}.png`)));
    assert.equal(photo.width, 480);
    assert.ok(existsSync(join(dir, `${name}-page.png`)));
    assert.equal(JSON.parse(readFileSync(join(dir, `${name}.json`), 'utf8')).corners.length, 4);
  }
});

test('detect prints the corners as JSON', () => {
  const r = run('detect', join(dir, 'easy-3-001.png'));
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  const truth = JSON.parse(readFileSync(join(dir, 'easy-3-001.json'), 'utf8'));
  assert.ok(cornerError(out.corners, truth.corners).max < 1);
  assert.ok(out.confidence > 0.5);
});

test('scan makes a two-page PDF and a PNG', () => {
  const pdf = join(dir, 'both.pdf');
  const r = run('scan', join(dir, 'easy-3-001.png'), join(dir, 'easy-3-002.png'), '-o', pdf, '--mode', 'bw');
  assert.equal(r.status, 0, r.stderr);
  const text = readFileSync(pdf).toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4'));
  assert.match(text, /\/Count 2/);
  assert.match(text, /\/BitsPerComponent 1/);
  assert.match(r.stderr, /page found/);

  const png = join(dir, 'one.png');
  const r2 = run('scan', join(dir, 'easy-3-002.png'), '-o', png, '--mode', 'gray', '--paper', 'none');
  assert.equal(r2.status, 0, r2.stderr);
  assert.ok(decodePng(readFileSync(png)).width > 100);
});

test('scan takes corners from the command line', () => {
  const png = join(dir, 'manual.png');
  const r = run('scan', join(dir, 'easy-3-001.png'), '-o', png, '--corners', '10,10,400,20,390,600,20,590', '--mode', 'none', '--paper', 'none');
  assert.equal(r.status, 0, r.stderr);
  const img = decodePng(readFileSync(png));
  assert.ok(Math.abs(img.width / img.height - 390 / 580) < 0.1);
});

test('bench prints a summary and writes a report', () => {
  const report = join(dir, 'report.json');
  const r = run('bench', '--count', '2', '--size', '480x640', '--set', 'easy', '--report', report);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /easy\s+\|\s+2 \|\s+2\/2/);
  const data = JSON.parse(readFileSync(report, 'utf8'));
  assert.equal(data.rows.length, 2);
  assert.equal(data.summary.easy.passed, 2);
});

test('helpful errors for bad input', () => {
  const notPng = join(dir, 'note.txt');
  writeFileSync(notPng, 'hello');
  const r = run('scan', notPng, '-o', join(dir, 'x.pdf'));
  assert.equal(r.status, 2);
  assert.match(r.stderr, /not a PNG/);
  assert.match(run('scan', join(dir, 'easy-3-001.png'), '-o', join(dir, 'x.jpg')).stderr, /\.pdf or \.png/);
  assert.match(run('frobnicate').stderr, /unknown command/);
  assert.match(run('scan', '--bogus').stderr, /Unknown option/i);
  assert.match(run('help').stdout, /flatbed scan/);
});
