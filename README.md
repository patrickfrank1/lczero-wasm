# lczero-wasm

> **This is not a project of the Leela Chess Zero team.** This package is
> made and published by others, who are not affiliated with the
> [Leela Chess Zero](https://lczero.org) project or its maintainers.
> Leela Chess Zero has not reviewed or endorsed it.
>
> **To the Leela Chess Zero maintainers:** if you would like to take over
> this project, its repository or its name on npm, please get in touch by
> opening an issue in the repository of this package.

Leela Chess Zero compiled to WebAssembly, with the same interface as
[stockfish.js](https://github.com/nmrugg/stockfish.js): the engine is a Web
Worker which speaks the UCI protocol.

The engine is built from the lc0 source code with the changes in this
repository, see "Build" below. Its
default neural network is embedded in it, like the network of
[stockfish.js](https://github.com/nmrugg/stockfish.js), so the engine is
complete in itself.
It uses the CPU backend without a BLAS library, and it is slow: a few
nodes per second with the default network, so it is suitable for
demonstrations and experiments, not for strong play. Search, rules and network
format are the same as in the native engine.

## Repository

| Path | Description |
| --- | --- |
| `lc0.js` | The engine as a Web Worker. Post UCI commands, receive UCI output. |
| `engine.js` | Loads the engine without a Worker, for pages which prefer that. |
| `index.cjs`, `cli.js` | The Node.js interface of the npm package. |
| `index.html`, `serve.js` | A page which tries the engine with the networks below, and a web server for it. |
| `test/` | The test suite, run it with `npm test`. |
| `build.sh`, `patches/`, `meson/` | The build: a script which checks out lc0, applies the changes of this repository to it and compiles it. |
| `LICENSE`, `README.md`, `package.json` | The license and the description of the npm package. |
| `lc0-engine.js`, `lc0-engine.wasm`, `build-info.json` | Created by the build: the compiled engine with its default network embedded (`t1-256x10-distilled-swa-2432500`, about 39 MB in total), and a record of what it was built from. |

## Browser

```js
const worker = new Worker("./lc0.js");

worker.onmessage = (event) => console.log(event.data);

worker.postMessage("uci");
worker.postMessage("position startpos");
worker.postMessage("go movetime 1000");
```

The worker can be started as a classic or as a module worker. Commands sent
before the engine has finished loading are kept until then. To stop the
engine, terminate the worker.

The engine searches on several threads. Browsers only allow that on pages
which are served with two HTTP headers:

```text
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

Without them the worker reports an error which says so. Whether a page is
served correctly can be checked with `crossOriginIsolated` in the browser
console. `serve.js` is a small web server which sends the headers:

```shell
node serve.js [port] [directory]
```

### Try it out

`index.html` is a small page for trying the engine. Start the server in this
repository and open the page:

```shell
node serve.js
```

Then open `http://localhost:8765/`. The page lets you choose any network of
"Networks" below and whether the engine evaluates it with its own code or
with ONNX Runtime Web, which is faster. It lists all of them once
`./build-onnx.sh` has downloaded them and made their models (see "Faster
search with ONNX Runtime Web"); before that, only the embedded network is
available. It also takes network files and models of your own. After each
search it shows how many nodes per second the engine reached, to compare
the networks.

## Networks

The engine has one network embedded, the default network in the table below.
Any network of the [lc0 network format](https://lczero.org/play/networks/bestnets/)
can be loaded in its place. All of them are slow in WebAssembly, and the
larger a network is, the slower the engine gets. The default network,
`t1-512x15x8h-distilled-swa-3395000` and the Maia networks were tried in this
engine; the others were not, they only use the same format. "ONNX model" is
the size of the model which the faster search described below needs.

### Networks for strong play

These are the [best networks of the Leela Chess Zero
project](https://lczero.org/play/networks/bestnets/). "Made for" is what the
lc0 website recommends them for; on the native engine, which is much faster.

| Network | File size | ONNX model | Made for | Download |
| --- | --- | --- | --- | --- |
| `t1-256x10-distilled-swa-2432500` | 37 MB | 81 MB | The smallest of the recommended networks. This is the embedded default. | [storage.lczero.org](https://storage.lczero.org/files/networks-contrib/t1-256x10-distilled-swa-2432500.pb.gz) |
| `t1-512x15x8h-distilled-swa-3395000` | 150 MB | 330 MB | Stronger play on CPUs and GPUs. | [storage.lczero.org](https://storage.lczero.org/files/networks-contrib/t1-512x15x8h-distilled-swa-3395000.pb.gz) |
| `t3-512x15x16h-distill2-swa-03477500` | 155 MB | 342 MB | Stronger play on CPUs and GPUs. | [storage.lczero.org](https://storage.lczero.org/files/networks-contrib/big-transformers/t3-512x15x16h-distill2-swa-03477500.pb.gz) |
| `T82-768x15x24h-swa-7464000` | 170 MB | 379 MB | Stronger play, mostly on GPUs. | [storage.lczero.org](https://storage.lczero.org/files/768x15x24h-t82-swa-7464000.pb.gz) |
| `BT3-768x15x24h-swa-2790000` | 191 MB | 410 MB | Stronger play, mostly on GPUs. | [storage.lczero.org](https://storage.lczero.org/files/networks-contrib/BT3-768x15x24h-swa-2790000.pb.gz) |
| `BT4-1024x15x32h-swa-6147500` | 336 MB | 741 MB | The strongest play, on large GPUs. | [storage.lczero.org](https://storage.lczero.org/files/networks-contrib/big-transformers/BT4-1024x15x32h-swa-6147500.pb.gz) |
| `BT4-1024x15x32h-swa-6147500-policytune-332` | 383 MB | 741 MB | The strongest play, on large GPUs. | [storage.lczero.org](https://storage.lczero.org/files/networks-contrib/BT4-1024x15x32h-swa-6147500-policytune-332.pb.gz) |

### Networks which play like humans

The [Maia networks](https://lczero.org/play/networks/sparring-nets/) were
trained on human games. Each one plays like a human of the given rating, with
human-like mistakes, which makes them useful for training and for casual play.
They were made by the [Maia Chess project](https://maiachess.com/) of the
University of Toronto. They are about 1.3 MB each. The engine searches much
faster with them than with the default network: on the machine where the
default network reached two nodes per second, they reached about 350. Their
models in ONNX format are 3 MB each.

| Network | Rating | Download |
| --- | --- | --- |
| `maia-1100` | 1100 | [maia-1100.pb.gz](https://github.com/CSSLab/maia-chess/releases/download/v1.0/maia-1100.pb.gz) |
| `maia-1200` | 1200 | [maia-1200.pb.gz](https://github.com/CSSLab/maia-chess/releases/download/v1.0/maia-1200.pb.gz) |
| `maia-1300` | 1300 | [maia-1300.pb.gz](https://github.com/CSSLab/maia-chess/releases/download/v1.0/maia-1300.pb.gz) |
| `maia-1400` | 1400 | [maia-1400.pb.gz](https://github.com/CSSLab/maia-chess/releases/download/v1.0/maia-1400.pb.gz) |
| `maia-1500` | 1500 | [maia-1500.pb.gz](https://github.com/CSSLab/maia-chess/releases/download/v1.0/maia-1500.pb.gz) |
| `maia-1600` | 1600 | [maia-1600.pb.gz](https://github.com/CSSLab/maia-chess/releases/download/v1.0/maia-1600.pb.gz) |
| `maia-1700` | 1700 | [maia-1700.pb.gz](https://github.com/CSSLab/maia-chess/releases/download/v1.0/maia-1700.pb.gz) |
| `maia-1800` | 1800 | [maia-1800.pb.gz](https://github.com/CSSLab/maia-chess/releases/download/v1.0/maia-1800.pb.gz) |
| `maia-1900` | 1900 | [maia-1900.pb.gz](https://github.com/CSSLab/maia-chess/releases/download/v1.0/maia-1900.pb.gz) |
| `maia-2200` | 2200 | [maia-2200.pb.gz](https://github.com/CallOn84/LeelaNets/raw/refs/heads/main/Nets/Maia%202200/maia-2200.pb.gz) |

The lc0 website recommends to search one node with them, `go nodes 1`.

### Using another network

How a network is given to the engine depends on how the engine is used. The
network replaces the embedded one.

In the browser, append the URL of the network file to the URL of the worker:

```js
new Worker("./lc0.js?network=" + encodeURIComponent(networkUrl));
```

The browser downloads the network file from that URL. It has to be a file
which the page is allowed to download, so put it on the page's own server.
As far as the authors could tell, the servers of the Leela Chess Zero
project do not allow pages of other sites to download their files. The page `index.html` of
this repository lets the user choose a network file instead; see "Try it out".

With `engine.js`, pass the network to `Lc0Engine.create()` or load it later:

```js
const engine = await Lc0Engine.create({networkUrl: "./maia-1900.pb.gz"});
// or
await engine.loadNetwork("./maia-1900.pb.gz");
```

In Node.js, name the network file on the command line, with the `--weights`
flag of lc0:

```shell
lczero-wasm --weights=maia-1900.pb.gz
node cli.js -w maia-1900.pb.gz
```

`require("lczero-wasm")` takes the same flag in `options.arguments`:

```js
const lc0 = require("lczero-wasm")((line) => console.log(line), {
  arguments: ["--weights=maia-1900.pb.gz"],
});
```

### Faster search with ONNX Runtime Web

The engine's own code evaluates its network without vector instructions, so
most of the time of a search goes into that. The engine can hand its network
to [ONNX Runtime Web](https://onnxruntime.ai/docs/get-started/with-javascript/web.html)
instead, which uses vector instructions and several threads. On the machine
of the authors, for a search of 97 nodes from the starting position in Chrome:

| Way of evaluating the network | Time |
| --- | --- |
| The engine's own code (1 thread) | 14 s |
| ONNX Runtime Web, 1 thread | 7.3 s |
| ONNX Runtime Web, 4 threads | 2.8 s |
| ONNX Runtime Web, 8 threads (the default there) | 1.9 s |

This needs the network as a model in ONNX format, besides the network file.
lc0 makes one from a network file, e.g. with a native lc0 binary:

```shell
lc0 leela2onnx --input=t1-256x10-distilled-swa-2432500.pb.gz --output=default.onnx
```

The model has to be made from the network which the engine uses: the one
embedded in it, or one given as described above. The model is about twice
the size of the network file, see the tables above.

`build-onnx.sh` of this repository makes the models of all networks of these
tables, or of the ones it names:

```shell
./build-onnx.sh
./build-onnx.sh maia-1900 t1-512x15x8h-distilled-swa-3395000
```

It downloads a network which is not in `build/networks/` yet and writes the
models to `build/onnx/<network>.onnx`. It needs a native lc0 binary for the
conversion, `build/native/lc0` by default or the one named in `LC0` (see
"Build" for how to make one). To make a single model by hand:

```shell
curl -fsSL -o maia-1900.pb.gz https://github.com/CSSLab/maia-chess/releases/download/v1.0/maia-1900.pb.gz
lc0 leela2onnx --input=maia-1900.pb.gz --output=maia-1900.onnx
```

All seventeen models were checked against the network code of lc0 on test
positions; they give the same results.

A network other than the embedded one is used with its model like this:

```js
new Worker("./lc0.js?network=" + encodeURIComponent(networkUrl) + "&onnx=" + encodeURIComponent(modelUrl));
```

```js
const engine = await Lc0Engine.create({
  networkUrl: "./maia-1900.pb.gz",
  onnx: {modelUrl: "./maia-1900.onnx"},
});
```

The engine still needs the network file: the model holds the computation,
the network file tells the engine which kinds of policy, value and moves-left
outputs the network has. A network loaded later with `engine.loadNetwork()`
has to be the one which the model was made from.

In the browser, append the URL of the model to the URL of the worker:

```js
new Worker("./lc0.js?onnx=" + encodeURIComponent(modelUrl));
```

The page then also needs `onnx-worker.mjs` next to `lc0.js`. It starts ONNX
Runtime Web, which the page loads from a content delivery network by default
(the bundle `ort.wasm.min.mjs` of version 1.31.1 on jsDelivr). To load it
from somewhere else instead, use `engine.js` and set `ortUrl`. ONNX Runtime
Web uses all but one of the processor's threads, at most 8; to change that,
append `&onnxThreads=4`.

With `engine.js`, pass the model to `Lc0Engine.create()`:

```js
const engine = await Lc0Engine.create({
  onnx: {modelUrl: "./default.onnx"},
});
```

Loading the model takes a moment; `create()` reports an error if the model
cannot be loaded. In Node.js, the package `onnxruntime-web` has to be
installed next to this package, and ONNX Runtime Web uses one thread there.

With `engine.js`, `provider: 'webgpu'` in the `onnx` option makes ONNX
Runtime Web use the graphics card where the browser supports that; see the
[compatibility table](https://onnxruntime.ai/docs/tutorials/web/ep-webgpu.html#environment-flags-and-browser-compatibility)
of ONNX Runtime Web. The authors could not measure how fast that is on a
graphics card.

On the command line, name the model with `--onnx`, together with the network
file when it is not the embedded one:

```shell
node cli.js --onnx=default.onnx
node cli.js --weights=maia-1900.pb.gz --onnx=maia-1900.onnx
```

`require("lczero-wasm")` takes the same flags in `options.arguments`.

## Node.js

These files also form an npm package, with the same interface
as the `stockfish` package:

```js
const lc0 = require("lczero-wasm")((line) => console.log(line));

lc0.postMessage("uci");
lc0.postMessage("go movetime 1000");
lc0.terminate();
```

`require("lczero-wasm")` starts the engine in a child process and returns an
object with:

- `postMessage(line)` or `processCommand(line)`: send a UCI command.
- `on("message", (line) => ...)` or `onmessage = (line) => ...`: receive output.
  The function passed to `require("lczero-wasm")(...)` is used for this as well.
- `on("error", (error) => ...)`: the engine could not be started or exited
  unexpectedly.
- `terminate()`: stop the engine. Call it when you are done, otherwise the
  process does not exit.

The package also provides an `lczero-wasm` command which reads UCI commands
from stdin and writes the output to stdout, like the native `lc0` binary:

```shell
echo -e "uci\nposition startpos\ngo movetime 1000" | lczero-wasm
```

The arguments of the command are the flags of the native `lc0`, e.g.
`--threads=4`, and `--weights=<file>` to use another network, see
"Networks" above.

To install it:

```shell
npm install lczero-wasm
npm install -g lczero-wasm    # for the lczero-wasm command
```

To try a version which is not published yet:

```shell
npm pack && npm install -g ./lczero-wasm-<version>.tgz
```

## Tests

```shell
npm test
```

The tests need no dependencies besides Node.js. They start the engine
through each interface, the command, `require("lczero-wasm")`, `engine.js`
and `lc0.js`, and check the UCI handshake and a short search. A search is
slow, so the suite takes about ten seconds. The tests of `serve.js` need the
files of the repository and are skipped in an installed package.

The tests of the ONNX Runtime Web backend additionally need the package
`onnxruntime-web` (`npm install`) and a model in ONNX format of the embedded
network:

```shell
./build-onnx.sh t1-256x10-distilled-swa-2432500
```

They are skipped when either is missing. Another model of the same network
can be named in the environment variable `LC0_ONNX_MODEL`.

## License and source

The package is distributed under the
[GNU General Public License](https://www.gnu.org/licenses/gpl-3.0.html),
version 3 or later. Its license text is in `LICENSE`.

The engine is Leela Chess Zero, Copyright (C) The LCZero Authors, together
with parts of these libraries: Abseil (Apache License 2.0), Eigen (Mozilla
Public License 2.0) and zlib (zlib license). The JavaScript code which loads
the engine, `lc0-engine.js`, is generated by
[Emscripten](https://emscripten.org/), whose runtime is under the MIT and
University of Illinois/NCSA licenses.

The source of the engine is the lc0 source code at the version named as
`lc0Commit` in `build-info.json`, with the patches from the `patches/`
directory of this repository applied, built by its `build.sh` script with the
Emscripten version named there. The npm package contains `build.sh`, the
patches and the build options in `meson/`. The field `lczeroWasmCommit` is
the version of this repository the engine was built from. If
`lczeroWasmCommitHasChanges` is `true`, uncommitted changes went into the
build, and the source corresponds to no commit.

The GPL gives everyone who distributes the engine, also as part of a website,
the right to receive its source, so pass this file and the access to the
source on.

The default network embedded in the engine was trained by the Leela Chess
Zero project. The authors of this package have not found a license statement
for the project's networks.

## Loading the engine without a Worker

`engine.js` loads the engine on the thread which calls it:

```js
import {Lc0Engine} from "./engine.js";

const engine = await Lc0Engine.create();
engine.onoutput = (line) => console.log(line);
engine.send("uci");
```

`Lc0Engine.create()` accepts:

- `networkUrl`: a network to load, which replaces the embedded one. Another
  network can also be loaded later with `engine.loadNetwork(url)`;
  `engine.networkUrl` is the network loaded this way, or `null` when the
  engine uses its embedded one.
- `arguments`: the engine's command line flags, e.g. `{arguments: ['--threads=4']}`.
- `onnx`: to have the network evaluated by ONNX Runtime Web, see above. Keys:
  `modelUrl` (required), `threads`, `provider` (`'wasm'`, the default, or
  `'webgpu'`), `ortUrl` (where to load onnxruntime-web from) and `workerUrl`
  (the worker which runs the model, by default `onnx-worker.mjs` next to
  `engine.js`). The engine then searches on one thread unless `arguments`
  says otherwise.
- `moduleUrl`: where to load `lc0-engine.js` from.
- Any option of the [Emscripten module](https://emscripten.org/docs/api_reference/module.html),
  e.g. `locateFile` to load `lc0-engine.wasm` from elsewhere.

## Build

The build needs the [Emscripten SDK](https://emscripten.org/docs/getting_started/downloads.html),
meson, ninja, git and curl:

```shell
source /path/to/emsdk/emsdk_env.sh
./build.sh
```

The source code of lc0 is not part of this repository. The script clones it
at the version pinned at the top of `build.sh` into `build/lc0`, applies the
patches from `patches/` to it, and compiles it. This produces
`lc0-engine.js` and `lc0-engine.wasm`. The build also downloads the default
network (about 40 MB) from the lc0 website and embeds it in the engine. Set
`LC0_NO_NETWORK=1` to build without an embedded network; such an engine needs
one given with `?network=<url>` or `loadNetwork()` before it can search.

The patches are:

1. `0001-portability-fixes.patch`: three small changes which let lc0 compile
   for WebAssembly. They do not affect the native engine.
2. `0002-wasm-entry-point.patch`: the entry point of the WebAssembly build and
   the build options, see "How it works" below.
3. `0003-onnx-web-backend.patch`: the `onnx-web` backend for the faster search
   with ONNX Runtime Web, see "How it works" below.

A native lc0 binary is needed to convert networks to models in ONNX format
(see `build-onnx.sh`). It is built from the same source, with meson and
ninja and the protocol buffer compiler `protoc`:

```shell
meson setup build/native build/lc0 -Dblas=true -Dsycl=off
meson compile -C build/native lc0
```

The two options make lc0 build its ordinary CPU backend; without any backend,
lc0 refuses to build.

## How it works

The patch `0002-wasm-entry-point.patch` gives lc0 a second entry point,
`src/wasm/main.cc`, which replaces the native `main()` in the WebAssembly
build. The native engine reads UCI commands from stdin; here,
`lc0_send_command()` puts a command in a queue which the engine's main thread
processes with the same code path as the native build. Engine output is
delivered to the `lc0Output()` function of the Emscripten module. The build
settings are in `meson/wasm32-emscripten`.

The patch `0003-onnx-web-backend.patch` adds the network backend `onnx-web`
for the faster search described above. It computes nothing itself: a search
thread writes the positions of a batch into the engine's memory and a short
request into a block of that memory, then waits there. The worker
`onnx-worker.mjs`, which shares the memory, evaluates the batch with ONNX
Runtime Web, writes the results back into the memory and wakes the thread.
The worker is started by `engine.js`, which also checks that the model loads.
