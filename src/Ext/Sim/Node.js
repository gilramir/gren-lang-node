// Node's externs in a simulation build (geng-lang m4-simulation.md §SM19).
//
// The process a simulated program sees is a fixed one, so that a run repeats:
// linux on x64, its arguments and environment from the runner's settings
// (`arguments`, `environment`) or the defaults below, the home and working
// directories the simulated file system has (§SM15). Its standard streams are
// the engine's (§SM17): what is written to stdout and stderr goes where the
// console's text goes, and stdin is empty and closed, as a program run with
// nothing piped to it and no terminal sees it.

var simExecPath = "/usr/bin/node";
var simScript = "/home/simulation/work/app";

function simSetting(name, fallback) {
  var config = _GengSim.config;
  return config && config[name] !== undefined ? config[name] : fallback;
}

function simEnvironment() {
  return simSetting("environment", {
    HOME: "/home/simulation",
    LANG: "C.UTF-8",
    PATH: "/usr/local/bin:/usr/bin:/bin",
    PWD: "/home/simulation/work",
    SHELL: "/bin/sh",
    USER: "simulation",
  });
}

// A writable whose bytes are text on one of the engine's outputs. A chunk
// that ends inside a character keeps the rest for the next, as a terminal
// shows it whole.
function simOutput(name) {
  var decoder = new TextDecoder("utf-8");
  return new _GengSim.streams.Writable(1, {
    write: function (chunk, ok) {
      var bytes = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      var text = decoder.decode(bytes, { stream: true });
      if (text !== "") _GengSim.output(name, text);
      ok();
    },
    close: function (ok) {
      var text = decoder.decode();
      if (text !== "") _GengSim.output(name, text);
      ok();
    },
    abort: function () {},
  });
}

function init(build, succeed, fail) {
  // The streams are the stream package's, which a program that never reads
  // or writes them does not load; then nothing can use them either.
  var streams = _GengSim.streams;
  var stdin = null;
  if (streams) {
    stdin = new streams.Readable(1);
    stdin.close();
  }
  return _GengSim.at(0, function () {
    succeed(
      build(
        simScript,
        "linux",
        "x64",
        [simExecPath, simScript].concat(simSetting("arguments", [])),
        streams ? simOutput("stdout") : null,
        streams ? simOutput("stderr") : null,
        stdin,
      ),
    );
  }, "Node.init");
}

function getPlatform(succeed, fail) {
  return _GengSim.at(0, function () { succeed("linux"); }, "Node.getPlatform");
}

function getCpuArchitecture(succeed, fail) {
  return _GengSim.at(0, function () { succeed("x64"); }, "Node.getCpuArchitecture");
}

function getEnvironmentVariables(build, succeed, fail) {
  var env = simEnvironment();
  var keys = Object.keys(env).sort();
  var values = keys.map(function (k) { return String(env[k]); });
  return _GengSim.at(0, function () { succeed(build(keys, values)); }, "Node.getEnvironmentVariables");
}

// Exiting ends the program. Under `geng simulate` a simulation's task is the
// program, and one that exits has not finished: the run says so, with the
// status. Run on its own, the process exits as the real one does, once what it
// wrote is written.
function exitWithCode(code, succeed, fail) {
  var config = _GengSim.config;
  if (config && config.report) {
    config.report(config.name, false, "it exited with status " + code + " before the task finished");
    return;
  }
  process.exitCode = code;
  process.stdout.write("", function () {
    process.stderr.write("", function () {
      process.exit();
    });
  });
}

function setExitCode(code, succeed, fail) {
  _GengSim.exitCode = code;
  if (!(_GengSim.config && _GengSim.config.report)) process.exitCode = code;
  return _GengSim.at(0, function () { succeed({}); }, "Node.setExitCode " + code);
}

// SIGNALS
//
// Nothing sends a simulated process a signal, so a listener is installed and
// never called.

function onSignal(signal, events, msg, succeed, fail) {
  return _GengSim.at(0, function () { succeed({ signal: signal }); }, "Node.onSignal " + signal);
}

function removeListener(handle, succeed, fail) {
  return _GengSim.at(0, function () { succeed({}); }, "Node.removeListener " + handle.signal);
}
