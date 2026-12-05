#!/usr/bin/env node
// Runs the lc0 engine with UCI commands on stdin and output on stdout, like
// the native lc0 binary. This is also the "lczero-wasm" command of the npm
// package.
//
//   echo -e "uci\nposition startpos\ngo movetime 1000" | node cli.js
//
//   node cli.js --weights=other-network.pb.gz   use another network
//   node cli.js --onnx=network.onnx             have the network evaluated by
//                                               ONNX Runtime Web (slower to
//                                               load, faster to search)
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

import {readFile} from 'node:fs/promises';
import path from 'node:path';

// Command line arguments are the engine's own flags, e.g. --threads=4, with
// two exceptions: the engine has a filesystem of its own and cannot read the
// network named with --weights=<file> or -w <file>. Such a file is read here
// instead and named by its path in the engine. And --onnx=<file> is not an
// engine flag at all: it names the ONNX model which the engine's onnx-web
// backend evaluates (see README.md).
//
// Returns {arguments, networks, onnx}, where networks is a list of
// {onDisk, inEngine} and onnx is the model file, if any.
function commandLineWithNetworks(args) {
  const arguments_ = [];
  const networks = [];
  let onnx;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    let file;
    let namesNext = false;  // the file is the argument after the flag
    if (flag.startsWith('--onnx=')) {
      onnx = flag.slice('--onnx='.length);
      if (!onnx) throw new Error('--onnx needs the path of a model in ONNX format');
      continue;
    } else if (flag.startsWith('--weights=')) file = flag.slice('--weights='.length);
    else if (flag === '--weights' || flag === '-w') {
      file = args[i + 1];
      namesNext = true;
    }
    if (file === undefined) {
      arguments_.push(flag);
      continue;
    }
    if (namesNext) i++;
    if (!file) throw new Error(`${flag} needs the path of a network file`);
    // "<autodiscover>" is a special value of the engine, not a file.
    if (file === '<autodiscover>') {
      arguments_.push(flag, file);
      continue;
    }
    const inEngine = `/lc0-network-${networks.length}.pb.gz`;
    networks.push({onDisk: file, inEngine});
    arguments_.push(`--weights=${inEngine}`);
  }
  return {arguments: arguments_, networks, onnx};
}

async function main() {
  // Whoever reads the output may close it early, e.g. `lczero-wasm | head -1`.
  // That is not an error of the engine.
  process.stdout.on('error', (error) => {
    if (error.code !== 'EPIPE') throw error;
    process.exit(0);
  });

  const {Lc0Engine} = await import('./engine.js');
  // The engine's threads do not keep Node.js running by themselves, so keep
  // the process alive until the engine stops.
  setInterval(() => {}, 3600000);
  const {arguments: args, networks, onnx} = commandLineWithNetworks(process.argv.slice(2));
  const engine = await Lc0Engine.create({
    arguments: args,
    // Resolved from the working directory here, as the user means it.
    onnx: onnx ? {modelUrl: path.resolve(onnx)} : undefined,
    // End the process when the engine stops, i.e. on "quit" or at the end of
    // the input.
    lc0OnExit: () => process.exit(0),
  });
  // Put the networks named on the command line where the engine finds them.
  for (const network of networks) {
    engine.writeFile(network.inEngine, await readFile(network.onDisk));
  }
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
    } else if (searching && line.startsWith('error')) {
      // A search which fails, e.g. because its weights file is missing,
      // reports an error and sends no "bestmove".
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
