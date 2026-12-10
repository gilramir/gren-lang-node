// ChildProcess's externs in a simulation build (geng-lang m4-simulation.md
// §SM16): no real program starts. Each is a stand-in the simulation gives
// (`Simulation.withPrograms`), a function from the arguments to how the
// program ended and how long it took. Its end is a timer, which may fire
// late, so the order in which programs end is among the choices.
//
// A program without a stand-in is not installed: without a shell it fails to
// start (ENOENT), and under one the shell says it is not found and exits 127,
// as /bin/sh does. A run outside `Simulation.run`, with no stand-ins given at
// all, stops with a message saying so. A piped child's output comes out on its
// streams when it ends, and one that reads its input ends its time after that
// input is closed (§SM18). While a run may have a fault, a child may not
// start (§SM21).
//
// A stand-in is given the child's environment, and one that talks (§SM23,
// Dgmk67) is given streams as well and runs from the start: its input is
// what the program writes to the child, as it writes it, and what it writes
// comes out where the child's output goes, as it writes it.

var simEmpty = new Uint8Array(0);

function simText(bytes) {
  return new TextDecoder().decode(bytes);
}

function simBytes(text) {
  return new TextEncoder().encode(text);
}

// The stand-in for a program, and the arguments it is given: by the program
// as written, or under a shell by the command's first word, the other words
// before the arguments. Null when there is none.
function simStandIn(program, args, shell) {
  var programs = _GengSim.programs;
  if (programs === undefined) {
    throw new Error(
      "ChildProcess under simulation runs a stand-in for each program, and this run was given none: " +
        "a simulation gives them with Simulation.withPrograms, under geng simulate (geng-lang m4-simulation.md SM16)",
    );
  }
  if (programs.has(program)) {
    return { run: programs.get(program), args: args };
  }
  if (shell) {
    var words = program.trim().split(/\s+/);
    if (programs.has(words[0])) {
      return { run: programs.get(words[0]), args: words.slice(1).concat(args) };
    }
  }
  return null;
}

// How a program without a stand-in ends under a shell.
function simNotFound(program) {
  return {
    exitCode: 127,
    output: simEmpty,
    errors: simBytes("/bin/sh: 1: " + program.trim().split(/\s+/)[0] + ": not found\n"),
    milliseconds: 0,
  };
}

// The directory a child runs in: the program's own, which the simulated
// file system's is, or the one it is given, made absolute from that.
function simDirectory(inheritCwd, cwd) {
  if (inheritCwd || cwd === "") return "/home/simulation/work";
  return cwd.charAt(0) === "/" ? cwd : "/home/simulation/work/" + cwd;
}

// A child that does not start, from a fault (§SM21): node's spawn fails with
// EAGAIN when the system has no room for another process.
function simNoStart(label, failed) {
  return _GengSim.at(0, failed, label + " does not start (EAGAIN)");
}

// The environment a child is started with: the program's own, that with the
// variables given, or only those, as node's spawn takes `env`.
function simChildEnvironment(envOption, envKeys, envValues) {
  var given = {};
  for (var i = 0; i < envKeys.length; i++) given[envKeys[i]] = envValues[i];
  if (envOption === 0) return _GengSim.environment();
  if (envOption === 1) return Object.assign(_GengSim.environment(), given);
  return given;
}

function simConcat(chunks) {
  var bytes = new Uint8Array(chunks.reduce(function (n, b) { return n + b.length; }, 0));
  var at = 0;
  chunks.forEach(function (b) { bytes.set(b, at); at += b.length; });
  return bytes;
}

// A stand-in's streams (§SM23): its input, which the caller pushes to and
// closes, and its output and errors, each a writable whose chunks go to the
// function given, as they are written. Null in a program without the stream
// package, whose stand-ins cannot talk.
function simStandInStreams(onOutput, onErrors) {
  var streams = _GengSim.streams;
  if (streams === undefined) return null;
  var sink = function (to) {
    return {
      write: function (chunk, ok) {
        to(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength).slice());
        ok();
      },
      close: function (ok) { ok(); },
      abort: function () {},
    };
  };
  return {
    input: new streams.Readable(1),
    output: new streams.Writable(1, sink(onOutput)),
    errors: new streams.Writable(1, sink(onErrors)),
  };
}

// Text on one of the engine's outputs, a character split across chunks kept
// whole.
function simTextTo(name) {
  var decoder = new TextDecoder("utf-8");
  return function (bytes) {
    var text = decoder.decode(bytes, { stream: true });
    if (text !== "") _GengSim.output(name, text);
  };
}

function simHasNul(program, args) {
  return program.indexOf("\0") >= 0 || args.some(function (a) { return a.indexOf("\0") >= 0; });
}

function run(
  makeSuccess,
  makeProgramError,
  makeInitError,
  program,
  args,
  shellChoice,
  shellValue,
  inheritCwd,
  cwd,
  envOption,
  envKeys,
  envValues,
  maxBuffer,
  runDuration,
  succeed,
  fail,
) {
  var shell = shellChoice !== 0;
  if (simHasNul(program, args)) {
    return _GengSim.at(0, function () {
      fail(makeInitError(program, args, "ERR_INVALID_ARG_VALUE"));
    }, "ChildProcess.run " + JSON.stringify(program) + " is refused");
  }
  var found = simStandIn(program, args, shell);
  if (found === null && !shell) {
    return _GengSim.at(0, function () {
      fail(makeInitError(program, args, "ENOENT"));
    }, "ChildProcess.run " + JSON.stringify(program) + " is not found");
  }
  var label = "ChildProcess.run " + JSON.stringify(program);
  if (_GengSim.fault(label)) return simNoStart(label, function () { fail(makeInitError(program, args, "EAGAIN")); });
  var started = _GengSim.now();
  var cancel = null;
  var cancelled = false;
  // A stand-in that is a task answers later, after its own virtual time; the
  // run's time limit counts that too.
  var ended = function (ran) {
    if (cancelled) return;
    var spent = _GengSim.now() - started;
    if (runDuration > 0 && spent + ran.milliseconds > runDuration) {
      cancel = _GengSim.timer(Math.max(0, runDuration - spent), function () {
        fail(makeProgramError(1, -1, "SIGTERM", simEmpty, simEmpty));
      }, label + " is killed at its " + runDuration + " ms");
      return;
    }
    cancel = _GengSim.timer(ran.milliseconds, function () {
      if (ran.output.length > maxBuffer || ran.errors.length > maxBuffer) {
        fail(makeProgramError(3, -1, "SIGTERM", ran.output.slice(0, maxBuffer), ran.errors.slice(0, maxBuffer)));
      } else if (ran.exitCode === 0) {
        succeed(makeSuccess(ran.output, ran.errors));
      } else {
        fail(makeProgramError(0, ran.exitCode, "", ran.output, ran.errors));
      }
    }, label + " exits " + ran.exitCode + " after " + ran.milliseconds + " ms");
  };
  if (found === null) ended(simNotFound(program));
  else {
    // What a stand-in that talks writes is its output, before its Ran's.
    var outs = [];
    var errs = [];
    var io = simStandInStreams(function (b) { outs.push(b); }, function (b) { errs.push(b); });
    if (io !== null) io.input.close();
    found.run(found.args, simEmpty, function (ran) {
      ended({
        exitCode: ran.exitCode,
        output: simConcat(outs.concat([ran.output])),
        errors: simConcat(errs.concat([ran.errors])),
        milliseconds: ran.milliseconds,
      });
    }, simDirectory(inheritCwd, cwd), simChildEnvironment(envOption, envKeys, envValues), io);
  }
  return function () {
    cancelled = true;
    if (cancel !== null) cancel();
  };
}

// SPAWN

// A child is how it ended, once it has, the tasks waiting for that, and how
// to stop its end from coming. Its output, when it inherits the program's, is
// written when it ends; when its streams are piped, it comes out on them then,
// and they close. A stand-in that reads its input is run when the child's
// input is closed, with all that was written to it.
function spawn(
  build,
  makeError,
  program,
  args,
  shellChoice,
  shellValue,
  inheritCwd,
  cwd,
  envOption,
  envKeys,
  envValues,
  runDuration,
  kind,
  succeed,
  fail,
) {
  var shell = shellChoice !== 0;
  var label = "ChildProcess.spawn " + JSON.stringify(program);
  if (simHasNul(program, args)) {
    return _GengSim.at(0, function () {
      fail(makeError(program, args, "ERR_INVALID_ARG_VALUE"));
    }, label + " is refused");
  }
  var found = simStandIn(program, args, shell);
  if (found === null && !shell) {
    return _GengSim.at(0, function () {
      fail(makeError(program, args, "ENOENT"));
    }, label + " is not found");
  }
  if (_GengSim.fault(label)) return simNoStart(label, function () { fail(makeError(program, args, "EAGAIN")); });
  var child = { ended: null, waiting: [], stop: null, pipes: null, finishing: false, killed: false };
  var piped = kind === 1;
  var input = [];
  var started = _GengSim.now();
  // Its end: after its time, or killed at its limit.
  var finish = function (ran) {
    child.finishing = true;
    if (child.stop !== null) child.stop();
    var killedAt = runDuration > 0 && _GengSim.now() - started + ran.milliseconds > runDuration;
    var delay = killedAt ? Math.max(0, started + runDuration - _GengSim.now()) : ran.milliseconds;
    child.stop = _GengSim.timer(delay, function () {
      if (killedAt) {
        simEnd(child, -1, "SIGTERM");
        return;
      }
      if (kind === 0) {
        if (ran.output.length > 0) _GengSim.output("stdout", simText(ran.output));
        if (ran.errors.length > 0) _GengSim.output("stderr", simText(ran.errors));
      }
      if (piped) {
        if (ran.output.length > 0) child.pipes.output.push(ran.output);
        if (ran.errors.length > 0) child.pipes.errors.push(ran.errors);
      }
      simEnd(child, ran.exitCode, "");
    }, killedAt ? label + " is killed at its " + runDuration + " ms" : label + " exits " + ran.exitCode + " after " + ran.milliseconds + " ms");
  };
  var talks = found !== null && found.run.talks === true;
  var reads = piped && found !== null && found.run.takesInput && !talks;
  // A stand-in that talks writes where the child's output goes: its pipes,
  // the program's own output, or nowhere.
  var writesTo = function (name, pipe) {
    if (piped) return function (b) { if (child.ended === null) child.pipes[pipe].push(b); };
    if (kind === 0) return simTextTo(name);
    return function () {};
  };
  var io = simStandInStreams(writesTo("stdout", "output"), writesTo("stderr", "errors"));
  if (!piped && io !== null) io.input.close();
  // The stand-in, with all that was written to the child: `finish` is called
  // with how it ended, at once or, for a task, when the task ends (§SM20). One
  // that talks is run at the start, and reads its input as it comes.
  var run = function () {
    child.finishing = true;
    if (found === null) finish(simNotFound(program));
    else found.run(found.args, simConcat(input), function (ran) {
      if (child.ended === null && !child.killed) finish(ran);
    }, simDirectory(inheritCwd, cwd), simChildEnvironment(envOption, envKeys, envValues), io);
  };
  if (piped) {
    var streams = _GengSim.streams;
    child.pipes = {
      input: new streams.Writable(1, {
        write: function (chunk, ok) {
          var bytes = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength).slice();
          if (talks && io !== null) io.input.push(bytes);
          else input.push(bytes);
          ok();
        },
        close: function (ok) {
          ok();
          if (talks && io !== null) io.input.close();
          if (reads && child.ended === null && !child.finishing && !child.killed) run();
        },
        abort: function () {},
      }),
      output: new streams.Readable(1),
      errors: new streams.Readable(1),
    };
  }
  _GengSim.at(0, function () {
    started = _GengSim.now();
    if (!reads) run();
    else if (runDuration > 0) {
      child.stop = _GengSim.timer(runDuration, function () {
        simEnd(child, -1, "SIGTERM");
      }, label + " is killed at its " + runDuration + " ms, its input still open");
    }
    succeed(
      piped
        ? build(child, true, child.pipes.input, child.pipes.output, child.pipes.errors)
        : build(child, false, null, null, null),
    );
  }, label + " starts");
}

function simEnd(child, code, signal) {
  if (child.ended !== null) return;
  child.ended = { code: code, signal: signal };
  if (child.pipes !== null) {
    child.pipes.output.close();
    child.pipes.errors.close();
  }
  var waiting = child.waiting;
  child.waiting = [];
  waiting.forEach(function (answer) {
    answer(child.ended);
  });
}

function waitForExit(ending, child, succeed, fail) {
  var answer = function (ended) {
    succeed(ending(ended.code, ended.signal));
  };
  if (child.ended !== null) {
    answer(child.ended);
  } else {
    child.waiting.push(answer);
  }
}

// The child ends by the signal as an event of its own, as a real one ends
// when node hears it has, after the kill.
function kill(child, succeed, fail) {
  if (child.ended === null && !child.killed) {
    child.killed = true;
    if (child.stop !== null) child.stop();
    _GengSim.at(0, function () {
      simEnd(child, -1, "SIGTERM");
    }, "ChildProcess.kill ends a child");
  }
  succeed();
}
