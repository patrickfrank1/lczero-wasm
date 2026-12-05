// Tests lc0.js: the engine as a Web Worker.
//
// Browsers have the Worker API, Node.js has not, so the tests run lc0.js in a
// worker of Node.js and provide what it needs from a browser worker: "self"
// and "location", and the calling of onmessage() for every message. The
// output is read from the worker's "message" events.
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
import {Worker} from 'node:worker_threads';

// A search takes several seconds, so wait longer than that before failing.
const TIMEOUT = 60_000;

const MOVE = '[a-h][1-8][a-h][1-8][qrbn]?';
const BESTMOVE = new RegExp(`^bestmove ${MOVE}( ponder ${MOVE})?$`);
const ID_NAME = /^id name Lc0 v\d/;
const WEIGHTS_FILE = 'option name WeightsFile type string default /lc0-loaded-network.pb.gz';

const LC0_URL = new URL('../lc0.js', import.meta.url);
// The network of the build, to load it as another network. It is part of the
// build directory, not of the package.
const BUILD_NETWORK = new URL('../build/default-network.pb.gz', import.meta.url);

// The code of the worker. workerData.url is the URL of lc0.js, with the query
// string which selects a network.
const WORKER_CODE = `
  'use strict';
  const {parentPort, workerData} = require('node:worker_threads');
  (async () => {
    globalThis.self = globalThis;
    self.location = {href: workerData.url, search: new URL(workerData.url).search};
    // The handler which lc0.js assigns.
    self.onmessage = null;
    // In a browser worker, postMessage() sends to the page.
    self.postMessage = (data) => parentPort.postMessage(data);
    parentPort.on('message', (data) => onmessage({data}));
    await import(workerData.url);
  })().catch((error) => {
    // Like an uncaught exception in the worker, this raises its "error" event.
    setTimeout(() => { throw error; });
  });
`;

// Starts lc0.js in a worker and collects the lines it posts. @search is the
// query string of the worker's URL, e.g. 'network=<url>'.
function startWorker(search = '') {
  const worker = new Worker(WORKER_CODE, {eval: true, workerData: {url: `${LC0_URL.href}?${search}`}});
  const running = {
    lines: [],
    errors: [],
    waiters: new Set(),
    send(line) {
      worker.postMessage(line);
    },
    // Resolves with the next line which matches @pattern, i.e. one which is
    // posted after this call; rejects with the worker's error if it fails, or
    // after @timeout ms.
    next(pattern, timeout = TIMEOUT) {
      return new Promise((resolve, reject) => {
        const waiter = {pattern, resolve, reject};
        waiter.timer = setTimeout(() => {
          running.waiters.delete(waiter);
          reject(new Error(`No line matching ${pattern} arrived within ${timeout} ms. Output:\n`
                           + running.lines.join('\n')));
        }, timeout);
        running.waiters.add(waiter);
        running.checkErrors();
      });
    },
    // Stops the worker, like terminating a worker in a browser.
    async stop() {
      await worker.terminate();
    },
    checkErrors() {
      if (!running.errors.length) return;
      for (const waiter of running.waiters) {
        clearTimeout(waiter.timer);
        waiter.reject(running.errors[0]);
      }
      running.waiters.clear();
    },
  };
  worker.on('message', (line) => {
    running.lines.push(line);
    for (const waiter of running.waiters) {
      if (waiter.pattern.test(line)) {
        running.waiters.delete(waiter);
        clearTimeout(waiter.timer);
        waiter.resolve(line);
      }
    }
  });
  worker.on('error', (error) => {
    running.errors.push(error);
    running.checkErrors();
  });
  return running;
}

// Sends "uci" and waits for the engine's answer.
async function handshake(running) {
  running.send('uci');
  assert.match(await running.next(ID_NAME), ID_NAME);
  assert.equal(await running.next(/^uciok$/), 'uciok');
}

test('the worker answers "uci", also to commands sent before the engine was loaded',
      {timeout: TIMEOUT}, async () => {
  const running = startWorker();
  try {
    // The engine takes a moment to load; the command is kept until then.
    running.send('uci');
    await handshake(running);
    running.send('isready');
    assert.equal(await running.next(/^readyok$/), 'readyok');
  } finally {
    await running.stop();
  }
});

test('the worker reports the result of a search', {timeout: TIMEOUT}, async () => {
  const running = startWorker();
  try {
    await handshake(running);
    running.send('position startpos');
    running.send('go movetime 100');
    assert.match(await running.next(/^info depth \d+ .*\bscore\b/), /^info depth \d+ /);
    assert.match(await running.next(BESTMOVE), BESTMOVE);
  } finally {
    await running.stop();
  }
});

test('the worker fails on a message which is not a string', {timeout: TIMEOUT}, async () => {
  const running = startWorker();
  try {
    running.send({command: 'uci'});
    await assert.rejects(running.next(/./), /expected a UCI command string, got object/);
  } finally {
    await running.stop();
  }
});

test('the worker loads the network named in its URL', {timeout: TIMEOUT}, async () => {
  if (!existsSync(BUILD_NETWORK)) {
    test.skip('needs build/default-network.pb.gz');
    return;
  }
  const running = startWorker(`network=${encodeURIComponent(BUILD_NETWORK.href)}`);
  try {
    await handshake(running);
    // The engine names the loaded network as its WeightsFile option.
    running.send('uci');
    assert.equal(await running.next(new RegExp(`^${WEIGHTS_FILE}$`)), WEIGHTS_FILE);
  } finally {
    await running.stop();
  }
});

test('the worker fails when the network named in its URL cannot be loaded', {timeout: TIMEOUT}, async () => {
  const missing = new URL('lczero-wasm-test-missing.pb.gz', BUILD_NETWORK);
  const running = startWorker(`network=${encodeURIComponent(missing.href)}`);
  try {
    await assert.rejects(running.next(/./), /ENOENT|could not fetch/);
  } finally {
    await running.stop();
  }
});
