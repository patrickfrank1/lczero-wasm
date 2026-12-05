#!/usr/bin/env node
// Runs the lc0 engine with UCI commands on stdin and output on stdout, like
// the native lc0 binary. This is also the "lczero-wasm" command of the npm
// package.
//
//   echo -e "uci\nposition startpos\ngo movetime 1000" | node cli.js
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

// Command line arguments are the engine's own flags, e.g. --threads=4.
async function main() {
  const {Lc0Engine} = await import('./engine.js');
  // The engine's threads do not keep Node.js running by themselves, so keep
  // the process alive until the engine stops.
  setInterval(() => {}, 3600000);
  const engine = await Lc0Engine.create({
    arguments: process.argv.slice(2),
    // End the process when the engine stops, i.e. on "quit" or at the end of
    // the input.
    lc0OnExit: () => process.exit(0),
  });
  // The engine answers a search with "bestmove". At the end of the input the
  // engine is stopped, but a search which is still running is allowed to
  // finish first.
  let searching = false;
  let onSearchFinished = null;
  engine.onoutput = (line) => {
    process.stdout.write(`${line}\n`);
    if (line.startsWith('bestmove')) {
      searching = false;
      onSearchFinished?.();
    }
  };

  // Commands can arrive split across chunks or several at a time.
  let buffered = '';
  process.stdin.setEncoding('utf8');
  const send = (line) => {
    if (/^go\b/.test(line)) searching = true;
    engine.send(line);
  };
  process.stdin.on('data', (chunk) => {
    buffered += chunk;
    let end;
    while ((end = buffered.indexOf('\n')) !== -1) {
      send(buffered.slice(0, end));
      buffered = buffered.slice(end + 1);
    }
  });
  process.stdin.on('end', () => {
    if (buffered) send(buffered);
    const quit = () => engine.send('quit');
    if (searching) {
      onSearchFinished = quit;
    } else {
      quit();
    }
  });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
