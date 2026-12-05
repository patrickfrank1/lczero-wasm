// Loads the lc0 WebAssembly engine on the thread which calls it.
//
//   import {Lc0Engine} from './engine.js';
//
//   const engine = await Lc0Engine.create();
//   engine.onoutput = (line) => console.log(line);
//   engine.send('uci');
//
// Commands are UCI command lines and output is UCI output, line by line.
//
// Most pages should not use this directly, but run the engine in a Worker
// with the same interface as stockfish.js instead:
//
//   const worker = new Worker('./lc0.js');
//   worker.onmessage = (event) => console.log(event.data);
//   worker.postMessage('uci');
//
// See lc0.js and README.md in this directory.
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

// Reads a network file. Browsers load it with fetch(); in Node.js a file on
// disk is read directly instead, as fetch() does not support file: URLs there.
async function readUrl_(url) {
  if (url.protocol === 'file:') {
    const {readFile} = await import('node:fs/promises');
    return readFile(url);
  }
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`could not fetch ${url}: ${response.status} ${response.statusText}`);
  }
  return response.arrayBuffer();
}

// Command line flags which select the onnx-web backend. Its worker evaluates
// one batch at a time, so there is nothing for further search threads to do;
// the search runs on one thread unless the caller says otherwise.
function onnxArguments(args) {
  const has = (flag) => args.some((arg) => arg === flag || arg.startsWith(flag + '='));
  return [
    ...(has('--backend') ? [] : ['--backend=onnx-web']),
    ...(has('--threads') ? [] : ['--threads=1']),
    ...args,
  ];
}

// The text in a buffer of the evaluator worker, which ends with zeros.
function text_(bytes) {
  let end = 0;
  while (end < bytes.length && bytes[end] !== 0) end++;
  // The bytes may lie in shared memory, which browsers' TextDecoder refuses,
  // so copy them out.
  return new TextDecoder().decode(Uint8Array.from(bytes.subarray(0, end)));
}

const kOrtCdn = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';

export class Lc0Engine {
  // Loads the engine and resolves when it is ready to accept commands.
  //
  // options:
  //   networkUrl - network to load for the engine, e.g. a .pb.gz from
  //                lczero.org. By default none is loaded and the engine uses
  //                the network which is embedded in it.
  //   arguments - engine command line flags, e.g. ['--threads=2']
  //   onnx - evaluate the network with ONNX Runtime Web in a worker next to
  //          the engine, which is faster than the engine's own code. The
  //          engine then uses one search thread and as many threads for
  //          ONNX Runtime as `threads` says. Keys:
  //            modelUrl - required. The network as a model in ONNX format,
  //                       made with "lc0 leela2onnx" from the same network
  //                       file as `networkUrl`, or from the embedded one.
  //            threads - threads for ONNX Runtime. Browsers: all but one of
  //                      the processor's threads, at most 8. Node.js: always
  //                      1, ONNX Runtime Web has no thread pool there.
  //            provider - execution provider of ONNX Runtime Web:
  //                       'wasm' (default) or 'webgpu'
  //            ortUrl - where to load onnxruntime-web from. Browsers: the
  //                     package's "wasm" (or "webgpu") bundle from jsDelivr.
  //                     Node.js: the installed package.
  //            workerUrl - the worker which runs the model, default:
  //                        onnx-worker.mjs next to this file
  //   moduleUrl - URL of the engine's lc0-engine.js, default: next to this file
  //   any option of the Emscripten module, see
  //   https://emscripten.org/docs/api_reference/module.html
  //   (e.g. `locateFile` to load lc0-engine.wasm from elsewhere)
  //
  // A network loaded with `networkUrl` or loadNetwork() replaces the
  // engine's embedded one.
  static async create(options = {}) {
    const {networkUrl, arguments: args = [], moduleUrl, onnx, ...moduleOptions} = options;
    const engine = new Lc0Engine();
    await engine.load_(moduleUrl ?? new URL('./lc0-engine.js', import.meta.url),
                       {...moduleOptions, arguments: onnx ? onnxArguments(args) : args});
    if (onnx) await engine.configureOnnx_(onnx);
    if (networkUrl) await engine.loadNetwork(networkUrl);
    return engine;
  }

  // The network which was loaded with loadNetwork(), or null if the engine
  // uses its embedded one.
  networkUrl = null;

  // Called with one line of engine output for every line the engine emits.
  onoutput = (line) => console.log(line);

  // Loads a network file (e.g. a .pb.gz from lczero.org) and makes the engine
  // use it for the following searches.
  async loadNetwork(url) {
    this.writeFile('/lc0-loaded-network.pb.gz', await readUrl_(new URL(url, this.moduleUrl_)));
    await this.send('setoption name WeightsFile value /lc0-loaded-network.pb.gz');
    this.networkUrl = String(url);
  }

  // Starts the worker which evaluates the network with ONNX Runtime Web, see
  // the `onnx` option of create(). The worker loads the model and then serves
  // the search threads of the engine through its memory, one request at a
  // time. It is kept until the engine stops.
  async configureOnnx_(onnx) {
    const browser = typeof process === 'undefined' || process.versions?.node === undefined;
    const provider = onnx.provider || 'wasm';
    const config = {
      model: new URL(onnx.modelUrl, this.moduleUrl_).href,
      provider,
      threads: browser ? onnx.threads ?? Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 2) - 1)) : 1,
      ort: onnx.ortUrl ?? (browser ? `${kOrtCdn}ort.${provider}.min.mjs` : undefined),
      worker: new URL(onnx.workerUrl ?? './onnx-worker.mjs', this.moduleUrl_).href,
    };
    const module = this.module_;
    const Worker = browser ? globalThis.Worker : (await import('node:worker_threads')).Worker;
    const worker = new Worker(new URL(config.worker), browser ? {type: 'module', name: 'lc0-evaluator'} : {});
    this.evaluator_ = worker;
    const failed = new Promise((_, reject) => {
      const onerror = (error) => reject(new Error(error?.message ? error.message : String(error)));
      if (browser) worker.onerror = onerror;
      else worker.on('error', onerror);
    });
    // The block of the engine's memory through which the search threads make
    // their requests, and a buffer for the reason if loading fails.
    const request = module.cwrap('lc0_evaluator_request', 'number', [])();
    const message = new Uint8Array(new SharedArrayBuffer(1024));
    const ready = new Int32Array(module.HEAPU8.buffer, request, 8);
    worker.postMessage({cmd: 'init', memory: module.HEAPU8.buffer, offset: request, message, config});
    // This thread may not block (Atomics.wait() is for workers only), so
    // look at the request block every now and then. Loading takes a while.
    const deadline = Date.now() + 600000;
    while (Atomics.load(ready, 6) === 0) {
      if (Date.now() > deadline) {
        worker.terminate();
        throw new Error('the evaluator worker did not answer');
      }
      await Promise.race([new Promise((resolve) => setTimeout(resolve, 50)), failed]);
    }
    if (Atomics.load(ready, 6) !== 1) {
      worker.terminate();
      throw new Error(`could not load the ONNX model ${config.model}: ${text_(message)}`);
    }
    // From now on the backend may hand batches to the worker.
    module.cwrap('lc0_set_evaluator_config', 'number', ['string'])(JSON.stringify(config));
    // A search waits for the worker; make it visible if the worker dies.
    failed.catch((error) => console.error(`lc0: the ONNX evaluator worker stopped: ${error.message}`));
  }

  // Queues a UCI command line, e.g. 'position startpos' or 'go movetime 1000'.
  // The command "quit" stops the engine, it cannot be used afterwards.
  send(line) {
    this.sendCommand_(line);
  }

  // Stores a file in the engine's in-memory filesystem.
  writeFile(path, bytes) {
    this.module_.FS.writeFile(path, new Uint8Array(bytes));
  }

  async load_(moduleUrl, moduleOptions) {
    this.moduleUrl_ = new URL(moduleUrl, import.meta.url);
    const {default: createLc0Module} = await import(moduleUrl);
    this.module_ = await createLc0Module({
      ...moduleOptions,
      lc0Output: (line) => this.onoutput(line),
      lc0OnExit: () => {
        this.evaluator_?.terminate();
        moduleOptions.lc0OnExit?.();
      },
    });
    // lc0_send_command() takes a string, so call it through cwrap(), which
    // converts between JavaScript strings and WebAssembly memory.
    this.sendCommand_ =
        this.module_.cwrap('lc0_send_command', 'number', ['string']);
  }
}
