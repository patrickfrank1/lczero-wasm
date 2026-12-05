// Tests the Node.js interfaces of the package: the "lczero-wasm" command
// (cli.js) and require('lczero-wasm') (index.cjs).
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

import {test, describe} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {execPath} from 'node:process';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {existsSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';

const CLI = fileURLToPath(new URL('../cli.js', import.meta.url));
const createLc0 = createRequire(import.meta.url)('../index.cjs');

// A search takes several seconds, so wait longer than that before failing.
const TIMEOUT = 60_000;

// Matches a move in UCI notation, e.g. "e2e4" or "e7e8q".
const MOVE = '[a-h][1-8][a-h][1-8][qrbn]?';
const BESTMOVE = new RegExp(`^bestmove ${MOVE}( ponder ${MOVE})?$`);
const ID_NAME = /^id name Lc0 v\d/;

// Collects lines and lets a test wait for a line which matches a pattern.
// With a stream, the lines are split from its chunks.
class Lines {
  constructor(stream) {
    this.all = [];
    this.waiters = new Set();
    if (!stream) return;
    let buffered = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => {
      buffered += chunk;
      let end;
      while ((end = buffered.indexOf('\n')) !== -1) {
        this.push(buffered.slice(0, end));
        buffered = buffered.slice(end + 1);
      }
    });
    stream.on('end', () => {
      if (buffered) this.push(buffered);
    });
  }

  push(line) {
    this.all.push(line);
    for (const waiter of this.waiters) {
      if (waiter.pattern.test(line)) {
        this.waiters.delete(waiter);
        waiter.finish(() => waiter.resolve(line));
      }
    }
  }

  // Resolves with the next line which matches @pattern, i.e. one which
  // arrives after this call. Rejects after @timeout ms.
  next(pattern, timeout = TIMEOUT) {
    return new Promise((resolve, reject) => {
      const waiter = {
        pattern,
        resolve,
        finish: (done) => done(),
      };
      const timer = setTimeout(() => {
        this.waiters.delete(waiter);
        reject(new Error(`No line matching ${pattern} arrived within ${timeout} ms. Output:\n`
                         + this.all.join('\n')));
      }, timeout);
      waiter.finish = (done) => {
        clearTimeout(timer);
        done();
      };
      this.waiters.add(waiter);
    });
  }
}

// Waits until @condition returns true, rejecting after @timeout ms.
async function until(condition, what, timeout = TIMEOUT) {
  const deadline = Date.now() + timeout;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`${what} did not happen within ${timeout} ms`);
    await delay(20);
  }
}

// Resolves with @promise, or rejects after @timeout ms with a message which
// names @what. The timer does not keep the process alive once @promise has
// settled.
function within(promise, what, timeout = TIMEOUT) {
  let timer;
  const limit = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} within ${timeout} ms`)), timeout);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

// Runs the "lczero-wasm" command with UCI commands on its stdin.
function startCli(args = []) {
  const child = spawn(execPath, [CLI, ...args], {stdio: ['pipe', 'pipe', 'pipe']});
  // Writing to a process which has exited fails; the tests do not need to know.
  child.stdin.on('error', () => {});
  const cli = {
    child,
    stdout: new Lines(child.stdout),
    stderr: new Lines(child.stderr),
    exited: new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('exit', (code, signal) => resolve({code, signal}));
    }),
    // Sends one UCI command line.
    send(line) {
      child.stdin.write(`${line}\n`);
    },
    // Ends the input like a pipe would, waits for the process to exit and
    // returns {code, signal}. A process which does not exit is killed, so
    // that a failed test does not hang.
    async finish() {
      child.stdin.end();
      let timer;
      const outcome = await Promise.race([
        this.exited,
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(null), TIMEOUT);
        }),
      ]);
      clearTimeout(timer);
      if (!outcome) {
        this.kill();
        throw new Error(`lczero-wasm did not exit at the end of its input. Output:\n`
                        + this.stdout.all.join('\n'));
      }
      return outcome;
    },
    kill() {
      child.kill();
    },
  };
  return cli;
}

// The engine's answer to "uci" has arrived.
async function handshake(lines) {
  assert.match(await lines.next(ID_NAME), ID_NAME);
  assert.equal(await lines.next(/^uciok$/), 'uciok');
}

describe('the lczero-wasm command', () => {
  test('answers "uci" and exits normally at the end of the input', {timeout: TIMEOUT * 2}, async () => {
    const cli = startCli();
    try {
      cli.send('uci');
      await handshake(cli.stdout);
      assert.equal((await cli.finish()).code, 0);
    } finally {
      cli.kill();
    }
  });

  test('exits on "quit"', {timeout: TIMEOUT * 2}, async () => {
    const cli = startCli();
    try {
      cli.send('uci');
      await handshake(cli.stdout);
      cli.send('quit');
      assert.deepEqual(await within(cli.exited, 'lczero-wasm did not exit on "quit"'),
                       {code: 0, signal: null});
    } finally {
      cli.kill();
    }
  });

  test('lets a search finish when the input ends', {timeout: TIMEOUT * 2}, async () => {
    const cli = startCli();
    try {
      cli.send('position startpos');
      cli.send('go movetime 100');
      assert.equal((await cli.finish()).code, 0);
    } finally {
      cli.kill();
    }
    const lines = cli.stdout.all;
    const info = lines.findIndex((line) => /^info depth \d+ .*\bscore\b/.test(line));
    const bestmove = lines.findIndex((line) => BESTMOVE.test(line));
    assert.ok(info !== -1, `no info line in:\n${lines.join('\n')}`);
    assert.ok(bestmove > info, `no bestmove after the info lines in:\n${lines.join('\n')}`);
  });

  test('stops when a search fails at the end of the input', {timeout: TIMEOUT * 2}, async () => {
    // Without its weights, the engine cannot search and reports an error
    // instead of a bestmove.
    const cli = startCli();
    try {
      cli.send('setoption name WeightsFile value /lczero-wasm-test-missing.pb.gz');
      cli.send('isready');
      cli.send('position startpos');
      cli.send('go movetime 100');
      assert.equal((await cli.finish()).code, 0);
    } finally {
      cli.kill();
    }
    assert.ok(cli.stdout.all.some((line) => line.startsWith('error ')),
              `no error line in:\n${cli.stdout.all.join('\n')}`);
  });

  test('reads commands which arrive split across chunks', {timeout: TIMEOUT * 2}, async () => {
    const cli = startCli();
    try {
      cli.child.stdin.write('is');
      await delay(200);
      cli.child.stdin.write('ready\n');
      assert.equal(await cli.stdout.next(/^readyok$/), 'readyok');
      assert.equal((await cli.finish()).code, 0);
    } finally {
      cli.kill();
    }
  });

  test('passes command line flags to the engine', {timeout: TIMEOUT * 2}, async () => {
    const cli = startCli(['--help']);
    try {
      await cli.stdout.next(/Usage:/);
      // --help ends the engine, so the command exits by itself.
      assert.deepEqual(await within(cli.exited, 'lczero-wasm did not exit after --help'),
                       {code: 0, signal: null});
    } finally {
      cli.kill();
    }
  });

  test('loads the network named with --weights, in both of its forms', {timeout: TIMEOUT * 2}, async () => {
    // The build's own network, as a network given by the user.
    const network = fileURLToPath(new URL('../build/default-network.pb.gz', import.meta.url));
    if (!existsSync(network)) {
      test.skip('needs build/default-network.pb.gz');
      return;
    }
    for (const flags of [['--weights=' + network], ['-w', network]]) {
      const cli = startCli(flags);
      try {
        cli.send('uci');
        assert.equal(await cli.stdout.next(/^option name WeightsFile type string default \/lc0-network-0.pb.gz$/),
                     'option name WeightsFile type string default /lc0-network-0.pb.gz');
        cli.send('position startpos');
        cli.send('go movetime 100');
        assert.match(await cli.stdout.next(BESTMOVE), BESTMOVE);
        cli.send('quit');
        assert.deepEqual(await within(cli.exited, 'lczero-wasm did not exit on "quit"'),
                         {code: 0, signal: null});
      } finally {
        cli.kill();
      }
    }
  });

  test('fails with an error when the network named with --weights cannot be read', {timeout: TIMEOUT * 2}, async () => {
    const cli = startCli(['--weights=lczero-wasm-test-missing.pb.gz']);
    try {
      await cli.stderr.next(/ENOENT/);
      const outcome = await within(cli.exited, 'lczero-wasm did not exit');
      assert.equal(outcome.code, 1);
    } finally {
      cli.kill();
    }
  });

  test('exits quietly when its output is closed early', {timeout: TIMEOUT * 2}, async () => {
    const child = spawn(execPath, [CLI], {stdio: ['pipe', 'pipe', 'pipe']});
    try {
      // Close the output, then make the engine write to it.
      const firstChunk = new Promise((resolve) => child.stdout.once('data', resolve));
      child.stdin.write('uci\n');
      await firstChunk;
      child.stdout.destroy();
      assert.deepEqual(await within(once(child, 'exit'), 'lczero-wasm did not exit'), [0, null]);
    } finally {
      child.kill();
    }
  });

  test('exits with an error when the engine rejects a flag',
        {todo: 'The engine neither exits nor reports the error', timeout: TIMEOUT * 2}, async () => {
    const cli = startCli(['--backend=lczero-wasm-test']);
    try {
      await cli.stderr.next(/must be one of the following values/);
      // Give the process a moment to exit by itself.
      const outcome = await Promise.race([cli.exited, delay(3_000).then(() => null)]);
      assert.ok(outcome, 'lczero-wasm did not exit');
      assert.notEqual(outcome.code, 0);
    } finally {
      cli.kill();
    }
  });
});

describe("require('lczero-wasm')", () => {
  test('is a function with the interface described in README.md', () => {
    assert.equal(typeof createLc0, 'function');
    assert.equal(createLc0.default, createLc0);
    const engine = createLc0();
    try {
      for (const method of ['postMessage', 'processCommand', 'on', 'terminate']) {
        assert.equal(typeof engine[method], 'function', method);
      }
      assert.equal(engine.onmessage, undefined);
    } finally {
      engine.terminate();
    }
  });

  test('passes the output to the callback and to message listeners', {timeout: TIMEOUT * 2}, async () => {
    const callback = new Lines();
    const listeners = new Lines();
    const engine = createLc0((line) => callback.push(line));
    try {
      const listener = (line) => listeners.push(line);
      assert.equal(engine.on('message', listener), engine);
      assert.equal(engine.on('error', () => {}), engine);
      assert.throws(() => engine.on('log', () => {}), /Unknown event type: log/);

      engine.postMessage('uci');
      await handshake(callback);
      // The listener received the same lines while the callback's were awaited.
      assert.ok(listeners.all.some((line) => ID_NAME.test(line)), listeners.all.join('\n'));
      assert.ok(listeners.all.includes('uciok'), listeners.all.join('\n'));
      engine.processCommand('isready');
      // Both wait for the line before any of them can receive it.
      const callbackReady = callback.next(/^readyok$/);
      const listenersReady = listeners.next(/^readyok$/);
      assert.equal(await callbackReady, 'readyok');
      assert.equal(await listenersReady, 'readyok');
    } finally {
      engine.terminate();
    }
  });

  test('onmessage is the single handler for the output', {timeout: TIMEOUT * 2}, async () => {
    const callback = new Lines();
    const handler = (line) => handlerLines.push(line);
    const handlerLines = new Lines();
    const engine = createLc0((line) => callback.push(line));
    try {
      engine.onmessage = handler;
      assert.equal(engine.onmessage, handler);
      engine.postMessage('uci');
      await handshake(handlerLines);
      // The lines arrive in order, so the callback would have had the lines
      // before "uciok" if it still received the output.
      assert.deepEqual(callback.all, []);
    } finally {
      engine.terminate();
    }
  });

  test('passes options.arguments to the engine', {timeout: TIMEOUT * 2}, async () => {
    const lines = new Lines();
    const engine = createLc0((line) => lines.push(line), {arguments: ['--help']});
    try {
      await lines.next(/Usage:/);
    } finally {
      engine.terminate();
    }
  });

  test('terminate() stops the engine process', {timeout: TIMEOUT * 2}, async () => {
    const lines = new Lines();
    const engine = createLc0((line) => lines.push(line));
    const childProcesses = () => process.getActiveResourcesInfo().filter((r) => r === 'ProcessWrap').length;
    try {
      engine.postMessage('uci');
      await handshake(lines);
      assert.equal(childProcesses(), 1);
      engine.terminate();
      await until(() => childProcesses() === 0, 'the engine process did not stop');
    } finally {
      engine.terminate();
    }
  });

  test("reports an engine which cannot start with an 'error' event",
        {todo: 'The engine neither exits nor reports the error', timeout: TIMEOUT * 2}, async () => {
    const errors = [];
    const engine = createLc0(null, {arguments: ['--backend=lczero-wasm-test']});
    try {
      engine.on('error', (error) => errors.push(error));
      await until(() => errors.length > 0, "no 'error' event", 1_000);
    } finally {
      engine.terminate();
    }
  });
});
