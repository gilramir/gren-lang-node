// ChildProcess's externs in a simulation build (geng-lang m4-simulation.md
// §SM16): no real program starts. Each is a stand-in the simulation gives
// (`Simulation.withPrograms`), a function from the arguments to how the
// program ended and how long it took. Its end is a timer, which may fire
// late, so the order in which programs end is among the choices.
//
// A program without a stand-in is not installed: without a shell it fails to
// start (ENOENT), and under one the shell says it is not found and exits 127,
// as /bin/sh does. A run outside `Simulation.run`, with no stand-ins given at
// all, stops with a message saying so. A piped child is not simulated, since
// streams are not yet.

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
  var ran = found === null ? simNotFound(program) : found.run(found.args);
  var label = "ChildProcess.run " + JSON.stringify(program);
  if (runDuration > 0 && ran.milliseconds > runDuration) {
    return _GengSim.timer(runDuration, function () {
      fail(makeProgramError(1, -1, "SIGTERM", simEmpty, simEmpty));
    }, label + " is killed at its " + runDuration + " ms");
  }
  return _GengSim.timer(ran.milliseconds, function () {
    if (ran.output.length > maxBuffer || ran.errors.length > maxBuffer) {
      fail(makeProgramError(3, -1, "SIGTERM", ran.output.slice(0, maxBuffer), ran.errors.slice(0, maxBuffer)));
    } else if (ran.exitCode === 0) {
      succeed(makeSuccess(ran.output, ran.errors));
    } else {
      fail(makeProgramError(0, ran.exitCode, "", ran.output, ran.errors));
    }
  }, label + " exits " + ran.exitCode + " after " + ran.milliseconds + " ms");
}

// SPAWN

// A child is how it ended, once it has, the tasks waiting for that, and how
// to stop its end from coming. Its output, when it inherits the program's,
// is written when it ends.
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
  if (kind === 1) {
    throw new Error(
      "ChildProcess.spawn with its streams piped is not simulated, since streams are not yet (geng-lang m4-simulation.md SM16)",
    );
  }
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
  var child = { ended: null, waiting: [], stop: null };
  _GengSim.at(0, function () {
    var ran = found === null ? simNotFound(program) : found.run(found.args);
    var killedAt = runDuration > 0 && ran.milliseconds > runDuration;
    child.stop = _GengSim.timer(killedAt ? runDuration : ran.milliseconds, function () {
      if (killedAt) {
        simEnd(child, -1, "SIGTERM");
        return;
      }
      if (kind === 0) {
        if (ran.output.length > 0) _GengSim.output("stdout", simText(ran.output));
        if (ran.errors.length > 0) _GengSim.output("stderr", simText(ran.errors));
      }
      simEnd(child, ran.exitCode, "");
    }, killedAt ? label + " is killed at its " + runDuration + " ms" : label + " exits " + ran.exitCode + " after " + ran.milliseconds + " ms");
    succeed(build(child, false, null, null, null));
  }, label + " starts");
}

function simEnd(child, code, signal) {
  if (child.ended !== null) return;
  child.ended = { code: code, signal: signal };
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
  if (child.ended === null && child.stop !== null) {
    child.stop();
    _GengSim.at(0, function () {
      simEnd(child, -1, "SIGTERM");
    }, "ChildProcess.kill ends a child");
  }
  succeed();
}
