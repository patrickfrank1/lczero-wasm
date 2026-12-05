#!/usr/bin/env node
// Static file server for trying out the lc0 WebAssembly build.
//
// Usage: node serve.js [port] [directory]
//   port       default 8765
//   directory  directory to serve, default: this directory
//
// The engine runs its search on several threads, which needs SharedArrayBuffer.
// Browsers only provide that on "cross-origin isolated" pages, so this server
// sends the two HTTP headers which enable it. Serving the files with a plain
// web server without them does not work.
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

import http from 'node:http';
import {createReadStream} from 'node:fs';
import {stat} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const contentTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.png': 'image/png',
  '.gz': 'application/gzip',
};

// Creates a server which sends the files in @root with the headers which
// let browsers run the engine's search threads. It is not listening yet.
export function createServer(root) {
  return http.createServer(async (request, response) => {
    response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    try {
      const url = new URL(request.url, 'http://localhost');
      let file = path.join(root, decodeURIComponent(url.pathname));
      // Directories serve their index.html. stat() also rejects paths that
      // escape the root, as they don't exist.
      if ((await stat(file)).isDirectory()) file = path.join(file, 'index.html');
      response.setHeader('Content-Type',
                         contentTypes[path.extname(file)] ?? 'application/octet-stream');
      createReadStream(file).pipe(response);
    } catch {
      response.statusCode = 404;
      response.end('Not found');
    }
  });
}

// Run as a program: serve @root on @port.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.argv[2] ?? 8765);
  const root = path.resolve(process.argv[3] ?? path.dirname(fileURLToPath(import.meta.url)));

  const server = createServer(root);
  server.on('error', (error) => {
    if (error.code === 'EADDRINUSE') {
      console.error(`Port ${port} is already in use, choose another one: node serve.js <port>`);
    } else {
      console.error(error);
    }
    process.exit(1);
  });

  server.listen(port, () => {
    console.log(`Serving ${root} at http://localhost:${port}/`);
  });
}
