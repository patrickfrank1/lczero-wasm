// The lc0 engine as a Web Worker, with the same interface as the engines of
// stockfish.js: post UCI command lines, receive UCI output lines.
//
//   const worker = new Worker('./lc0.js');
//   worker.onmessage = (event) => console.log(event.data);
//   worker.postMessage('uci');
//   worker.postMessage('position startpos');
//   worker.postMessage('go movetime 1000');
//
// The worker can be started as a classic or as a module worker. It needs these
// files next to it, where build.sh puts them:
//
//   lc0-engine.js   loads the engine
//   lc0-engine.wasm the engine, with its default neural network embedded
//
// To use another network, append ?network=<url> to the URL of this worker.
//
// To have the network evaluated by ONNX Runtime Web, which is faster, append
// ?onnx=<url> with a model in ONNX format made from the network, e.g.
// ./lc0.js?onnx=default.onnx. The page then also needs onnx-worker.mjs next to
// this file, see README.md. ?onnxThreads=<n> sets the threads which ONNX
// Runtime may use.
//
// The engine searches on several threads, which browsers only allow on pages
// served with cross-origin isolation headers. Without them the worker fails
// with an error, see README.md.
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

(async () => {
  // Commands which arrive before the engine is loaded are kept until then.
  const pending = [];
  let engine = null;

  onmessage = (event) => {
    if (typeof event.data !== 'string') {
      throw new Error(`lc0: expected a UCI command string, got ${typeof event.data}`);
    }
    if (engine) {
      engine.send(event.data);
    } else {
      pending.push(event.data);
    }
  };

  try {
    if (typeof SharedArrayBuffer === 'undefined') {
      throw new Error('lc0 needs SharedArrayBuffer for its search threads, which browsers only '
                      + 'provide on cross-origin isolated pages. Serve the page with the headers '
                      + '"Cross-Origin-Opener-Policy: same-origin" and '
                      + '"Cross-Origin-Embedder-Policy: require-corp".');
    }
    const {Lc0Engine} = await import(new URL('./engine.js', self.location.href));
    const params = new URLSearchParams(self.location.search);
    const networkUrl = params.get('network') ?? undefined;
    const onnxUrl = params.get('onnx');
    engine = await Lc0Engine.create({
      networkUrl,
      onnx: onnxUrl ? {modelUrl: onnxUrl, threads: +(params.get('onnxThreads') || 0) || undefined} : undefined,
    });
    engine.onoutput = (line) => postMessage(line);
    for (const command of pending) engine.send(command);
    pending.length = 0;
  } catch (error) {
    // Report the failure to the page like an uncaught exception, which
    // raises the worker's "error" event.
    setTimeout(() => {
      throw error;
    });
  }
})();
