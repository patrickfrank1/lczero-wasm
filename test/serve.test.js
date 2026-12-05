// Tests serve.js: the web server which sends the headers the engine needs.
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
import {existsSync} from 'node:fs';
import {mkdtemp, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';

const SERVE = new URL('../serve.js', import.meta.url);
if (!existsSync(SERVE)) {
  // serve.js is part of the repository, not of the npm package.
  test('serve.js', {skip: 'needs the files of the repository'}, () => {});
} else {
  const {createServer} = await import(SERVE);

  // Serves @root on a free port and resolves to the server's base URL.
  // Call stop() to stop it.
  async function serve(root) {
    const server = createServer(root);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    return {
      url: `http://127.0.0.1:${server.address().port}`,
      stop: () => new Promise((resolve) => server.close(resolve)),
    };
  }

  // A directory with a file of each type the server knows.
  async function files() {
    const root = await mkdtemp(path.join(tmpdir(), 'lczero-wasm-test-'));
    await Promise.all([
      writeFile(path.join(root, 'index.html'), '<h1>lc0</h1>'),
      writeFile(path.join(root, 'script.js'), 'console.log(1)'),
      writeFile(path.join(root, 'module.mjs'), 'console.log(1)'),
      writeFile(path.join(root, 'data.json'), '{}'),
      writeFile(path.join(root, 'engine.wasm'), '\0asm'),
      writeFile(path.join(root, 'network.pb.gz'), ''),
      writeFile(path.join(root, 'other.txt'), 'other'),
    ]);
    return root;
  }

  test('sends the headers which let browsers run the engine threads', async () => {
    const site = await serve(await files());
    try {
      const response = await fetch(`${site.url}/index.html`);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cross-origin-opener-policy'), 'same-origin');
      assert.equal(response.headers.get('cross-origin-embedder-policy'), 'require-corp');
      assert.equal(await response.text(), '<h1>lc0</h1>');
    } finally {
      await site.stop();
    }
  });

  test('sends the files of a directory with their content types', async () => {
    const site = await serve(await files());
    try {
      for (const [file, type] of [
        ['/index.html', 'text/html; charset=utf-8'],
        ['/script.js', 'text/javascript; charset=utf-8'],
        ['/module.mjs', 'text/javascript; charset=utf-8'],
        ['/data.json', 'application/json'],
        ['/engine.wasm', 'application/wasm'],
        ['/network.pb.gz', 'application/gzip'],
        ['/other.txt', 'application/octet-stream'],
      ]) {
        const response = await fetch(site.url + file);
        assert.equal(response.status, 200, file);
        assert.equal(response.headers.get('content-type'), type, file);
        await response.arrayBuffer();
      }
    } finally {
      await site.stop();
    }
  });

  test('serves index.html for the root', async () => {
    const site = await serve(await files());
    try {
      const response = await fetch(`${site.url}/`);
      assert.equal(response.status, 200);
      assert.equal(await response.text(), '<h1>lc0</h1>');
    } finally {
      await site.stop();
    }
  });

  test('answers 404 for a missing file and for a path outside the directory', async () => {
    const site = await serve(await files());
    try {
      for (const request of ['/missing.html', '/missing/', '/%2e%2e/%2e%2e/etc/passwd', '/../etc/passwd']) {
        const response = await fetch(`${site.url}${request}`);
        assert.equal(response.status, 404, request);
        assert.equal(await response.text(), 'Not found', request);
      }
    } finally {
      await site.stop();
    }
  });

  test('the server stops', async () => {
    const site = await serve(await files());
    await site.stop();
    await assert.rejects(fetch(`${site.url}/`));
  });
}
