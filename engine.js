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

export class Lc0Engine {
  // Loads the engine and resolves when it is ready to accept commands.
  //
  // options:
  //   networkUrl - network to load for the engine, e.g. a .pb.gz from
  //                lczero.org. By default none is loaded and the engine uses
  //                the network which is embedded in it.
  //   arguments - engine command line flags, e.g. ['--threads=2']
  //   moduleUrl - URL of the engine's lc0-engine.js, default: next to this file
  //   any option of the Emscripten module, see
  //   https://emscripten.org/docs/api_reference/module.html
  //   (e.g. `locateFile` to load lc0-engine.wasm from elsewhere)
  //
  // A network loaded with `networkUrl` or loadNetwork() replaces the
  // engine's embedded one.
  static async create(options = {}) {
    const {networkUrl, arguments: args = [], moduleUrl, ...moduleOptions} = options;
    const engine = new Lc0Engine();
    await engine.load_(moduleUrl ?? new URL('./lc0-engine.js', import.meta.url),
                       {...moduleOptions, arguments: args});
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
    });
    // lc0_send_command() takes a string, so call it through cwrap(), which
    // converts between JavaScript strings and WebAssembly memory.
    this.sendCommand_ =
        this.module_.cwrap('lc0_send_command', 'number', ['string']);
  }
}
