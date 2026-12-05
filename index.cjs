// Node.js interface of the lczero-wasm package.
//
//   const lc0 = require('lczero-wasm')(function onMessage(line) {
//     console.log(line);
//   });
//   lc0.postMessage('uci');
//   lc0.postMessage('go movetime 1000');
//   lc0.terminate();
//
// Like the stockfish.js package, this starts the engine in a child process
// (see cli.js), which speaks UCI on stdin and stdout.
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

'use strict';

const {spawn} = require('node:child_process');
const path = require('node:path');

/**
 * Starts the engine.
 *
 * @param {(line: string) => void} onMessage called with every line the engine
 *        outputs. May be omitted when using `engine.on('message', ...)`.
 * @param {{arguments?: string[]}} [options] arguments: the engine's command
 *        line flags, e.g. ['--threads=4'].
 * @returns {object} an object with the interface described in README.md
 */
function createLc0(onMessage, {arguments: args = []} = {}) {
  const child = spawn(process.execPath, [path.join(__dirname, 'cli.js'), ...args], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });

  const listeners = new Set(onMessage ? [onMessage] : []);
  const errorListeners = new Set();
  const engine = {
    /** Sends a UCI command line. */
    postMessage(line) {
      child.stdin.write(`${line}\n`);
    },
    /** Same as postMessage(). */
    processCommand(line) {
      engine.postMessage(line);
    },
    /** Registers a listener for 'message' (a line of output) or 'error'. */
    on(type, listener) {
      if (type === 'message') listeners.add(listener);
      else if (type === 'error') errorListeners.add(listener);
      else throw new Error(`Unknown event type: ${type}`);
      return engine;
    },
    /** Stops the engine. It cannot be used afterwards. */
    terminate() {
      child.kill();
    },
  };
  // Like a Worker, `onmessage` is a single handler for engine output.
  Object.defineProperty(engine, 'onmessage', {
    set(listener) {
      listeners.clear();
      if (listener) listeners.add(listener);
    },
    get() {
      return [...listeners][0];
    },
  });

  let buffered = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffered += chunk;
    let end;
    while ((end = buffered.indexOf('\n')) !== -1) {
      const line = buffered.slice(0, end);
      buffered = buffered.slice(end + 1);
      for (const listener of listeners) listener(line);
    }
  });
  const reportError = (error) => {
    for (const listener of errorListeners) listener(error);
  };
  child.on('error', reportError);
  child.on('exit', (code, signal) => {
    // Being terminated is not an error; exiting on its own is, as the engine
    // is meant to run until terminate().
    if (code !== 0 && signal !== 'SIGTERM' && signal !== 'SIGKILL') {
      reportError(new Error(`lc0 exited with code ${code}`));
    }
  });
  return engine;
}

module.exports = createLc0;
module.exports.default = createLc0;
