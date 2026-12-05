// Tests package.json and build-info.json: that the npm package contains what
// the engine needs, and that it records what it was built from.
//
// This file is part of Leela Chess Zero.
// Copyright (C) 2026 The LCZero Authors
//
// Leela Chess Zero is free software: you can redistribute it and/or modify
// it under the terms of the GNU General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// Leela Chess Zero is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU General Public License for more details.
//
// You should have received a copy of the GNU General Public License
// along with Leela Chess Zero.  If not, see <http://www.gnu.org/licenses/>.

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const ROOT = new URL('../', import.meta.url);
const rootPath = (...parts) => fileURLToPath(new URL(parts.join('/'), ROOT));
const pkg = JSON.parse(readFileSync(rootPath('package.json'), 'utf8'));

test('the entry points exist', () => {
  assert.ok(existsSync(rootPath(pkg.main)), pkg.main);
  for (const [name, target] of Object.entries(pkg.exports)) {
    assert.ok(existsSync(rootPath(target)), `${name} -> ${target}`);
  }
  for (const target of Object.values(pkg.bin)) {
    assert.ok(existsSync(rootPath(target)), target);
  }
});

test('the files of the package exist', () => {
  for (const file of pkg.files) {
    assert.ok(existsSync(rootPath(file)), file);
  }
  for (const needed of ['LICENSE', 'README.md', 'build-info.json', 'index.cjs', 'cli.js', 'lc0.js',
                        'engine.js', 'lc0-engine.js', 'lc0-engine.wasm', 'onnx-worker.mjs']) {
    assert.ok(pkg.files.includes(needed), `package.json does not list ${needed}`);
  }
});

test('the interfaces can load the engine and each other', () => {
  // What each file loads relative to itself, and the package.json entry
  // which gives access to it.
  const loads = {
    'lc0.js': ['./engine.js'],
    'engine.js': ['./lc0-engine.js', './onnx-worker.mjs'],
    // index.cjs starts cli.js, which loads engine.js, which loads the wasm.
    'index.cjs': ['cli.js', 'engine.js', 'lc0-engine.js'],
    'cli.js': ['./engine.js', './lc0-engine.js'],
  };
  for (const [file, needed] of Object.entries(loads)) {
    for (const name of needed) {
      assert.ok(existsSync(rootPath(file, '..', name)), `${file} needs ${name}`);
    }
  }
  // engine.js and lc0-engine.js are entry points of their own, for pages
  // which load them through the package, e.g. with a bundler.
  assert.equal(pkg.exports['./engine.js'], './engine.js');
  assert.equal(pkg.exports['./lc0-engine.js'], './lc0-engine.js');
  assert.equal(pkg.exports['./lc0-engine.wasm'], './lc0-engine.wasm');
});

test('the npm package contains the files the engine needs', {timeout: 120_000}, async () => {
  const packed = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: rootPath(),
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    shell: process.platform === 'win32',
  });
  if (packed.error || !packed.stdout.trim().startsWith('[')) {
    test.skip(`could not run npm: ${packed.error ?? packed.stderr}`);
    return;
  }
  const files = new Set(JSON.parse(packed.stdout)[0].files.map((file) => file.path));
  for (const needed of [...pkg.files, 'package.json']) {
    // A directory is in the package when any of its files is.
    const inPackage = files.has(needed) || [...files].some((file) => file.startsWith(`${needed}/`));
    assert.ok(inPackage, `${needed} is not in the npm package`);
  }
});

test('build-info.json records what the engine was built from', () => {
  const info = JSON.parse(readFileSync(rootPath('build-info.json'), 'utf8'));
  assert.match(info.lc0Commit, /^[0-9a-f]{40}$/);
  assert.match(info.emscripten, /^\d+\.\d+\.\d+$/);
  assert.equal(typeof info.lczeroWasmCommitHasChanges, 'boolean');
  assert.ok(Array.isArray(info.patches) && info.patches.length > 0);
  for (const {file, sha256} of info.patches) {
    assert.match(sha256, /^[0-9a-f]{64}$/);
    const patch = rootPath('patches', file);
    if (!existsSync(patch)) continue;  // the patches are part of the repository
    assert.equal(createHash('sha256').update(readFileSync(patch)).digest('hex'), sha256, file);
  }
});

test('the demo page offers every network of README.md, with and without ONNX', () => {
  const readme = readFileSync(rootPath('README.md'), 'utf8');
  const tables = readme.slice(readme.indexOf('## Networks'), readme.indexOf('### Using another network'));
  const documented = Array.from(tables.matchAll(/^\| `([^`]+)` \|/gm), (match) => match[1]);
  const demo = readFileSync(rootPath('index.html'), 'utf8');
  const offered = Array.from(demo.matchAll(/^  \['([^']+)', '([^']+)', '([^']+)', /gm),
                             (match) => ({name: match[1], file: match[2], model: match[3]}));
  assert.deepEqual(offered.map(({name}) => name), documented);
  // The sizes are the ones of the tables of README.md.
  const maiaNote = /Their\s+models in ONNX format are (.+?) each/.exec(tables)?.[1];
  for (const {name, file, model} of offered) {
    const row = tables.split('\n').find((line) => line.startsWith(`| \`${name}\``));
    if (name.startsWith('maia-')) assert.equal(model, maiaNote, name);
    else assert.ok(row.includes(`| ${file} | ${model} |`), `${name}: ${file}, ${model}`);
  }
});
