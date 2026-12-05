// Tests engine.js: Lc0Engine, which loads the engine on the calling thread.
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

import {test, after} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {Lc0Engine} from '../engine.js';

// A search takes several seconds, so wait longer than that before failing.
const TIMEOUT = 60_000;

const MOVE = '[a-h][1-8][a-h][1-8][qrbn]?';
const BESTMOVE = new RegExp(`^bestmove ${MOVE}( ponder ${MOVE})?$`);
const ID_NAME = /^id name Lc0 v\d/;
const WEIGHTS_FILE = 'option name WeightsFile type string default /lc0-loaded-network.pb.gz';

// The network of the build, to load it as another network. It is part of the
// build directory, not of the package.
const BUILD_NETWORK = new URL('../build/default-network.pb.gz', import.meta.url);

// A loaded engine keeps the Node.js process alive, also after it has stopped,
// so cli.js ends its process when the engine does. The same is needed here,
// once the tests have run and their results are reported.
after(() => setImmediate(() => process.exit()));

// Waits until @condition returns true, throwing after @timeout ms.
async function until(condition, what, timeout = TIMEOUT) {
  const deadline = Date.now() + timeout;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`${what} within ${timeout} ms`);
    await delay(10);
  }
}

// Loads an engine which collects its output. @options are the options of
// Lc0Engine.create(), and additionally onExit, called every time the engine
// stops. The engine must be stopped with stop().
async function startEngine({onExit, ...options} = {}) {
  let exits = 0;
  const engine = await Lc0Engine.create({
    ...options,
    lc0OnExit: () => {
      exits++;
      onExit?.();
    },
  });
  const lines = [];
  const waiters = new Set();
  engine.onoutput = (line) => {
    lines.push(line);
    for (const waiter of waiters) {
      if (waiter.pattern.test(line)) {
        waiters.delete(waiter);
        clearTimeout(waiter.timer);
        waiter.resolve(line);
      }
    }
  };
  const running = {
    engine,
    lines,
    // Whether the engine has stopped, e.g. on "quit" or --help.
    get exited() {
      return exits > 0;
    },
    // Resolves with the next line which matches @pattern, i.e. one which
    // arrives after this call. Rejects after @timeout ms.
    next(pattern, timeout = TIMEOUT) {
      return new Promise((resolve, reject) => {
        const waiter = {pattern, resolve};
        waiter.timer = setTimeout(() => {
          waiters.delete(waiter);
          reject(new Error(`No line matching ${pattern} arrived within ${timeout} ms. Output:\n`
                           + lines.join('\n')));
        }, timeout);
        waiters.add(waiter);
      });
    },
    // Stops the engine if it is still running, and waits for it.
    async stop() {
      if (running.exited) return;
      engine.send('quit');
      await until(() => running.exited, 'The engine did not stop on "quit"');
    },
  };
  return running;
}

// Sends "uci" and waits for the engine's answer.
async function handshake(running) {
  running.engine.send('uci');
  assert.match(await running.next(ID_NAME), ID_NAME);
  assert.equal(await running.next(/^uciok$/), 'uciok');
}

test('Lc0Engine.create() loads the engine', {timeout: TIMEOUT}, async () => {
  const running = await startEngine();
  try {
    assert.ok(running.engine instanceof Lc0Engine);
    assert.equal(running.engine.networkUrl, null);
    await handshake(running);
    running.engine.send('isready');
    assert.equal(await running.next(/^readyok$/), 'readyok');
  } finally {
    await running.stop();
  }
});

test('a search reports its progress and a best move', {timeout: TIMEOUT}, async () => {
  const running = await startEngine();
  try {
    running.engine.send('position startpos moves e2e4');
    running.engine.send('go movetime 100');
    assert.match(await running.next(/^info depth \d+ .*\bscore\b/), /^info depth \d+ /);
    assert.match(await running.next(BESTMOVE), BESTMOVE);
  } finally {
    await running.stop();
  }
});

test('"quit" stops the engine, which then no longer answers', {timeout: TIMEOUT}, async () => {
  let exits = 0;
  const running = await startEngine({onExit: () => exits++});
  await handshake(running);
  assert.equal(exits, 0);
  await running.stop();
  assert.equal(exits, 1);
  const lineCount = running.lines.length;
  running.engine.send('uci');
  await delay(500);
  assert.equal(running.lines.length, lineCount);
});

test('options are passed to the Emscripten module', {timeout: TIMEOUT}, async () => {
  const located = [];
  const running = await startEngine({
    locateFile: (file, prefix) => {
      located.push(file);
      return prefix + file;
    },
  });
  try {
    await handshake(running);
    assert.ok(located.includes('lc0-engine.wasm'), `locateFile() was called for ${located}`);
  } finally {
    await running.stop();
  }
});

test('the output goes to console.log by default', {timeout: TIMEOUT}, async () => {
  const logged = [];
  const log = console.log;
  console.log = (line) => logged.push(line);
  try {
    const engine = await Lc0Engine.create();
    engine.send('uci');
    await until(() => logged.includes('uciok'), 'The output was not logged', 5_000);
    assert.ok(logged.some((line) => ID_NAME.test(line)), `no id line in ${logged}`);
    const exited = new Promise((resolve) => {
      engine.module_.lc0OnExit = resolve;
    });
    engine.send('quit');
    await exited;
  } finally {
    console.log = log;
  }
});

test('writeFile() stores a file in the engine', {timeout: TIMEOUT}, async () => {
  const running = await startEngine();
  try {
    await handshake(running);
    running.engine.writeFile('/lczero-wasm-test.txt', new TextEncoder().encode('hello'));
    assert.equal(running.engine.module_.FS.readFile('/lczero-wasm-test.txt', {encoding: 'utf8'}), 'hello');
  } finally {
    await running.stop();
  }
});

test('a network which cannot be loaded makes create() fail', {timeout: TIMEOUT}, async () => {
  const missing = new URL('lczero-wasm-test-missing.pb.gz', BUILD_NETWORK);
  // A file is read with fs, which reports ENOENT; a URL is fetched.
  await assert.rejects(Lc0Engine.create({networkUrl: missing}), /ENOENT|could not fetch/);
});

test('loadNetwork() makes the engine use another network file', {timeout: TIMEOUT}, async () => {
  if (!existsSync(BUILD_NETWORK)) {
    test.skip('needs build/default-network.pb.gz');
    return;
  }
  const running = await startEngine();
  try {
    await handshake(running);
    await running.engine.loadNetwork(BUILD_NETWORK);
    assert.equal(running.engine.networkUrl, String(BUILD_NETWORK));
    // The engine names the loaded network as its WeightsFile option.
    running.engine.send('uci');
    assert.equal(await running.next(new RegExp(`^${WEIGHTS_FILE}$`)), WEIGHTS_FILE);
    // and searches with it.
    running.engine.send('position startpos');
    running.engine.send('go movetime 100');
    assert.match(await running.next(BESTMOVE), BESTMOVE);
  } finally {
    await running.stop();
  }
});

test('a network which cannot be loaded makes loadNetwork() fail', {timeout: TIMEOUT}, async () => {
  const running = await startEngine();
  try {
    const missing = new URL('lczero-wasm-test-missing.pb.gz', BUILD_NETWORK);
    await assert.rejects(running.engine.loadNetwork(missing), /ENOENT|could not fetch/);
    assert.equal(running.engine.networkUrl, null);
  } finally {
    await running.stop();
  }
});

test('a module which does not exist makes create() fail', {timeout: TIMEOUT}, async () => {
  const missing = new URL('./lczero-wasm-test-missing.js', import.meta.url);
  await assert.rejects(Lc0Engine.create({moduleUrl: missing}), /lczero-wasm-test-missing/);
});

test('the engine can be loaded from another moduleUrl', {timeout: TIMEOUT}, async () => {
  const moduleUrl = pathToFileURL(fileURLToPath(new URL('../lc0-engine.js', import.meta.url)));
  const running = await startEngine({moduleUrl});
  try {
    await handshake(running);
  } finally {
    await running.stop();
  }
});
