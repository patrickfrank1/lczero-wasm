// Tests the onnx-web backend: the engine evaluating its network with ONNX
// Runtime Web in a worker (onnx-worker.mjs).
//
// These tests need a model in ONNX format of the network which the engine is
// built with. It is not part of the package; make it from the network of the
// build directory with a native lc0:
//
//   build/native/lc0 leela2onnx --input=build/default-network.pb.gz \
//     --output=build/default-network.onnx
//
// or name another model of the same network in LC0_ONNX_MODEL. Without a
// model, or without the package onnxruntime-web, the tests which need them
// are skipped.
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
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {Lc0Engine} from '../engine.js';

// A search takes several seconds, so wait longer than that before failing.
const TIMEOUT = 120_000;
const MOVE = '[a-h][1-8][a-h][1-8][qrbn]?';
const MODEL = process.env.LC0_ONNX_MODEL
    ?? fileURLToPath(new URL('../build/default-network.onnx', import.meta.url));
const WORKER = new URL('../onnx-worker.mjs', import.meta.url);

// A loaded engine keeps the Node.js process alive, also after it has stopped,
// so cli.js ends its process when the engine does. The same is needed here,
// once the tests have run and their results have been reported.
after(() => setImmediate(() => process.exit()));

// Waits until @condition returns true, throwing after @timeout ms.
async function until(condition, what, timeout = TIMEOUT) {
  const deadline = Date.now() + timeout;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`${what} within ${timeout} ms`);
    await delay(10);
  }
}

// Loads an engine which collects its output, and stops it when @body has run.
async function withEngine(options, body) {
  let exits = 0;
  const engine = await Lc0Engine.create({...options, lc0OnExit: () => exits++});
  const lines = [];
  engine.onoutput = (line) => lines.push(line);
  try {
    await body({
      engine,
      lines,
      // The last line matching @pattern.
      find: (pattern) => lines.findLast((line) => pattern.test(line)),
      // Searches @nodes nodes from the starting position and returns the last
      // "info" line before the final move.
      async search(nodes) {
        lines.length = 0;
        engine.send('position startpos');
        engine.send(`go nodes ${nodes}`);
        await until(() => /^bestmove /.test(lines.at(-1) ?? ''), `The search of ${nodes} nodes`);
        return lines.findLast((line) => line.startsWith('info '));
      },
    });
  } finally {
    if (exits === 0) {
      engine.send('quit');
      await until(() => exits > 0, 'The engine did not stop on "quit"');
    }
  }
}

// The parts of an "info" line which depend on the evaluation of the root
// position: its score and the principal variation. (The node rate differs
// between the two ways of evaluating.)
function assessment(info) {
  return info.replace(/^info /, '').match(/score .*$/)[0].replace(/ nps \d+/, '');
}

const needsModel = existsSync(MODEL) ? {} : {skip: `needs ${MODEL}`};

const needsRuntime = existsSync(new URL('../node_modules/onnxruntime-web', import.meta.url)) ?
    {} : {skip: 'needs the package onnxruntime-web: npm install'};
const needsBoth = {...needsModel, ...needsRuntime};

test('the worker evaluates the requests of the engine', needsBoth, async () => {
  // Drive the worker as the engine does: a request block in a shared buffer,
  // which the worker loads the model for and then watches.
  const {Worker} = await import('node:worker_threads');
  const worker = new Worker(WORKER);
  const failed = new Promise((_, reject) => worker.on('error', reject));
  const batch = 2;
  const perPosition = 112 * 8 * 8;
  const memory = new SharedArrayBuffer(32 + (batch * (perPosition + 1862)) * 4);
  const request = new Int32Array(memory, 0, 8);
  const message = new Uint8Array(new SharedArrayBuffer(1024));
  // Two positions, the second one a copy of the first: 112 planes of 64 floats.
  const input = new Float32Array(memory, 32, batch * perPosition);
  for (let p = 0; p < perPosition; p++) input[p] = (p * 7919) % 100 < 5 ? 1 : 0;
  input.copyWithin(perPosition, 0);
  const output = new Float32Array(memory, 32 + input.byteLength, batch * 1862);
  try {
    worker.postMessage({cmd: 'init', memory, offset: 0, message,
                        config: {model: pathToFileURL(MODEL).href}});
    const deadline = Date.now() + TIMEOUT;
    while (Atomics.load(request, 6) === 0) {
      if (Date.now() > deadline) throw new Error('The worker did not load the model');
      await Promise.race([delay(10), failed]);
    }
    assert.equal(Atomics.load(request, 6), 1, new TextDecoder().decode(message));
    // Hand over the batch and wait for the worker, like the search threads.
    Atomics.store(request, 2, 32);
    Atomics.store(request, 3, batch);
    Atomics.store(request, 4, 32 + input.byteLength);
    Atomics.store(request, 0, 1);
    Atomics.notify(request, 0);
    while (Atomics.load(request, 0) === 1) {
      if (Date.now() > deadline) throw new Error('The worker did not answer the request');
      await Promise.race([delay(10), failed]);
    }
    assert.equal(Atomics.load(request, 1), 0);
    // Win, draw and loss probabilities which add up to 1 for each position,
    // and the same result for both positions.
    for (const sample of [0, 1]) {
      const at = sample * 1862 + 1858;
      assert.ok(Math.abs(output[at] + output[at + 1] + output[at + 2] - 1) < 1e-4);
    }
    assert.deepEqual(output.slice(1862), output.slice(0, 1862));
    // A policy logit for every move, and a positive estimate of the moves left.
    assert.ok(output.slice(0, 1858).every(Number.isFinite));
    assert.ok(output[1861] > 0);
  } finally {
    await worker.terminate();
  }
});

test('the engine searches with the network evaluated by ONNX Runtime Web', needsBoth, async () => {
  await withEngine({onnx: {modelUrl: MODEL}}, async (running) => {
    const info = await running.search(8);
    assert.match(running.find(/^bestmove /), new RegExp(`^bestmove ${MOVE}`));
    assert.match(info, /score cp -?\d+/);
  });
});

test('the engine evaluates the same positions as with its own code', needsBoth, async () => {
  // The same search with and without the backend: the position of the root is
  // evaluated the same way, so the score and the first move are the same.
  const withOnnx = [];
  await withEngine({onnx: {modelUrl: MODEL}}, async (running) => {
    withOnnx.push(assessment(await running.search(10)));
  });
  const ownCode = [];
  await withEngine({}, async (running) => {
    ownCode.push(assessment(await running.search(10)));
  });
  assert.equal(withOnnx[0], ownCode[0]);
});

test('an ONNX model which cannot be loaded is reported where the engine is created', async () => {
  await assert.rejects(
      Lc0Engine.create({onnx: {modelUrl: new URL('missing.onnx', import.meta.url)}}),
      /could not load the ONNX model .*missing\.onnx/);
});

test('cli.js searches with --onnx', needsBoth, async () => {
  const child = spawn(process.execPath,
                      [fileURLToPath(new URL('../cli.js', import.meta.url)), `--onnx=${MODEL}`],
                      {stdio: ['pipe', 'pipe', 'inherit']});
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  // The engine stops when its input ends, after the search.
  child.stdin.end('uci\nposition startpos\ngo nodes 4\n');
  const deadline = Date.now() + TIMEOUT;
  while (child.exitCode === null) {
    if (Date.now() > deadline) throw new Error(`cli.js did not end. Output:\n${output}`);
    await delay(50);
  }
  assert.equal(child.exitCode, 0, output);
  assert.match(output, new RegExp(`^bestmove ${MOVE}`, 'm'));
});
