// Evaluates batches of positions with ONNX Runtime Web, for the "onnx-web"
// backend of the engine. The engine's search thread starts this file as a
// worker and waits for its answers, see patches/0003-onnx-web-backend.patch.
//
// Most pages should not start this worker themselves, but set the `onnx`
// option when creating the engine, see engine.js.
//
// The embedder of the engine starts this worker (engine.js of lczero-wasm
// does when the engine is created with the `onnx` option) and sends one
// message:
//
//   {cmd: 'init', memory, offset, message, config}
//     Loads the model and then serves the engine's search threads. `memory`
//     is the engine's memory (a SharedArrayBuffer), and at byte `offset`
//     lies the request block of the engine, eight int32:
//       [0] state:   0 = idle, 1 = a request is waiting or being worked on
//       [1] status:  0 = the last request succeeded, 1 = it failed
//       [2] input:   address of the positions, `batch` times 112 * 8 * 8
//                   floats, layout [position][plane][row][col]
//       [3] batch:   number of positions
//       [4] output:  where to write the results; per position 1858 policy
//                   logits, then the win, draw and loss probabilities (a
//                   single value for a model without them), then the estimate
//                   of the moves left (0 if the model has none). On failure
//                   the reason is written there as text instead.
//       [5] turn:   taken by the search thread which may submit a request
//       [6] ready:  0 = loading, 1 = the worker serves requests, 2 = loading
//                   failed; the reason is then in `message`
//       [7] unused
//     A search thread sets state to 1 and wakes the worker with
//     Atomics.notify(); the worker sets it back to 0 when the results are
//     written and wakes the thread in turn.
// The keys of `config`:
//   model - URL of the model in ONNX format (a path in Node.js). Required.
//   threads - threads which ONNX Runtime may use. Browsers: 1 unless set;
//             more need a cross-origin isolated page, as the engine does
//             anyway. Node.js: always 1, ONNX Runtime Web has no thread pool
//             there.
//   provider - execution provider of ONNX Runtime Web: 'wasm' (default) or
//              'webgpu'.
//   ort - where to import onnxruntime-web from. The default is the package
//         name, which Node.js resolves. A worker in a browser cannot resolve
//         it, so give the URL of one of the package's bundles there, e.g.
//         https://cdn.jsdelivr.net/npm/onnxruntime-web/dist/ort.wasm.min.mjs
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

// The names which lc0's converter (leela2onnx) gives the model's input and
// outputs.
const INPUT = '/input/planes';
const POLICY = '/output/policy';
const WDL = '/output/wdl';
const MLH = '/output/mlh';
const kPlanes = 112;
const kSquares = 64;
const kPolicyOutputs = 1858;
// Policy, three values, moves left.
const kOutputsPerSample = kPolicyOutputs + 4;
const kMessageLength = 1024;
// The slots of the request block, see the comment at the top.
const kState = 0, kStatus = 1, kInput = 2, kBatch = 3, kOutput = 4, kTurn = 5, kReady = 6;

const inNode = typeof process === 'object' && process.versions?.node !== undefined;

// Writes text to the first bytes of a Uint8Array, followed by zeros.
function writeText(bytes, text) {
  bytes.fill(0);
  bytes.set(new TextEncoder().encode(String(text)).subarray(0, bytes.length - 1));
}

async function readModel(url) {
  if (inNode) {
    const {readFile} = await import('node:fs/promises');
    const file = url.startsWith('file:') ? (await import('node:url')).fileURLToPath(url) : url;
    return readFile(file);
  }
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`could not fetch ${url}: ${response.status} ${response.statusText}`);
  }
  return response.arrayBuffer();
}

// ONNX Runtime Web and the model's session.
let ort = null;
let session = null;

async function initialize(config) {
  ort = await import(config.ort || 'onnxruntime-web');
  // ONNX Runtime Web has no thread pool in Node.js.
  ort.env.wasm.numThreads = inNode ? 1 : config.threads || 1;
  session = await ort.InferenceSession.create(await readModel(config.model), {
    executionProviders: [config.provider || 'wasm'],
  });
}

// Evaluates `batch` positions, floats of `input` from byte `inputOffset`, and
// writes the results to `output` from byte `outputOffset`.
async function evaluate(input, inputOffset, batch, output, outputOffset) {
  const positions = new Float32Array(input, inputOffset, batch * kPlanes * kSquares);
  const outputs = await session.run({
    [INPUT]: new ort.Tensor('float32', positions, [batch, kPlanes, 8, 8]),
  });
  const result = new Float32Array(output, outputOffset, batch * kOutputsPerSample);
  const policy = outputs[POLICY].data;
  const wdl = outputs[WDL];
  const mlh = outputs[MLH]?.data;
  // The value output has three probabilities, or one value for a network
  // without win, draw, loss outputs.
  const hasWdl = wdl.dims[1] === 3;
  for (let sample = 0; sample < batch; sample++) {
    const out = sample * kOutputsPerSample;
    result.set(policy.subarray(sample * kPolicyOutputs, (sample + 1) * kPolicyOutputs), out);
    for (let i = 0; i < wdl.dims[1]; i++) {
      result[out + kPolicyOutputs + i] = wdl.data[sample * wdl.dims[1] + i];
    }
    if (mlh) result[out + kPolicyOutputs + 3] = mlh[sample];
  }
}

// Serves the engine's search threads: loads the model, then waits for a
// request in the request block and evaluates it, until the worker is stopped.
async function serve(request, message, config) {
  try {
    await initialize(config);
  } catch (error) {
    writeText(message, error && error.message ? error.message : error);
    Atomics.store(request, kReady, 2);
    return;
  }
  Atomics.store(request, kReady, 1);
  for (;;) {
    // Only the search threads change the state, and they wait for the worker
    // in turn, so waiting without a time limit is fine here.
    while (Atomics.load(request, kState) === 0) Atomics.wait(request, kState, 0);
    const batch = Atomics.load(request, kBatch);
    const input = Atomics.load(request, kInput);
    const output = Atomics.load(request, kOutput);
    let status = 0;
    try {
      await evaluate(request.buffer, input, batch, request.buffer, output);
    } catch (error) {
      status = 1;
      writeText(new Uint8Array(request.buffer, output, kMessageLength),
                error && error.message ? error.message : error);
    }
    Atomics.store(request, kStatus, status);
    Atomics.store(request, kState, 0);
    Atomics.notify(request, kState);
  }
}

async function handle(event) {
  const request = event.data;
  if (request.cmd === 'init') {
    const request_ = new Int32Array(request.memory, request.offset, 8);
    if (!request.config?.model) {
      writeText(request.message, 'the configuration has no "model"');
      Atomics.store(request_, kReady, 2);
      return;
    }
    await serve(request_, request.message, request.config);
    return;
  }
  // Nothing waits for an answer to an unknown message, so make it visible.
  throw new Error(`unknown command: ${request.cmd}`);
}

if (inNode) {
  // Node.js workers do not call a global onmessage().
  const {parentPort} = await import('node:worker_threads');
  parentPort.on('message', (data) => handle({data}));
} else {
  onmessage = handle;
}
