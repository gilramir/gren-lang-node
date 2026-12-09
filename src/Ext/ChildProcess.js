// ChildProcess's externs: `run` (m1b-extern.md §H8 step 5) and `spawn` with
// the child it answers (m1b-source.md §SO16).
//
// The options arrive flattened, since a record does not cross (D192), and the
// three outcomes are built by the Geng functions passed first.

var process = require("node:process");
var childProcess = require("node:child_process");
var stream = require("node:stream");
var fs = require("node:fs");
var path = require("node:path");

// A command line for a shell: `program` as the caller wrote it, which may be
// shell syntax on purpose, and each argument quoted for the shell that reads
// it, so an argument is never a command (Dnene82, the security review's L2:
// `run perm "echo" [ "x; id" ]` ran `id`). The shell is the one node runs:
// `cmd.exe` (ComSpec) for `true` on Windows and `/bin/sh` elsewhere, or the
// named one, read by its file name.
//
// Under cmd, a batch file (`.cmd`, `.bat`) reads its arguments a second time,
// when it expands `%*` or `%1`, so a quoted `&` that the first reading kept
// runs there: a `.cmd` given `a"&echo x>f` ran the `echo` (geng-lang releasing.md
// RL20, row 03, measured on Windows 11; the class is BatBadBut). For one, each
// argument is escaped for cmd twice, as cross-spawn does.
function commandLine(program, args, shell, cwd) {
  var name =
    shell === true
      ? process.platform === "win32"
        ? process.env.comspec || "cmd.exe"
        : "/bin/sh"
      : String(shell);
  var base = name.split(/[\\/]/).pop().toLowerCase().replace(/\.exe$/, "");
  var quote =
    base === "cmd"
      ? isBatchFile(program, cwd)
        ? function (arg) {
            return cmdMetaEscaped(cmdQuoted(arg));
          }
        : cmdQuoted
      : base === "powershell" || base === "pwsh"
        ? powershellQuoted
        : posixQuoted;
  return [program].concat(args.map(quote)).join(" ");
}

// Whether cmd runs `program`'s first word as a batch file: by its extension
// if it has one, and otherwise as cmd finds it, in the working directory and
// then each `PATH` directory, trying each `PATHEXT` extension in turn. A name
// it cannot find is not one, and cmd will fail to run it anyway.
function isBatchFile(program, cwd) {
  var first = program.trim();
  first = first.startsWith('"')
    ? first.slice(1).split('"')[0]
    : first.split(/\s/)[0];
  var batch = /\.(cmd|bat)$/i;
  if (path.extname(first) !== "") {
    return batch.test(first);
  }
  var exts = (process.env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
  var dirs = /[\\/]/.test(first)
    ? [""]
    : [cwd || process.cwd()].concat((process.env.PATH || "").split(path.delimiter).filter(Boolean));
  for (var i = 0; i < dirs.length; i++) {
    for (var j = 0; j < exts.length; j++) {
      var candidate = path.resolve(cwd || process.cwd(), dirs[i], first + exts[j]);
      try {
        if (fs.statSync(candidate).isFile()) {
          return batch.test(exts[j]);
        }
      } catch (e) {}
    }
  }
  return false;
}

// sh, bash, zsh, dash and fish alike: runs in single quotes, and `'` and `\`
// escaped between them, since fish reads `\'` inside single quotes as a quote
// (puritty's P5 measured the difference).
function posixQuoted(arg) {
  if (arg === "") return "''";
  return arg
    .split(/(['\\])/)
    .map(function (part) {
      return part === "'" || part === "\\"
        ? "\\" + part
        : part === ""
          ? ""
          : "'" + part + "'";
    })
    .join("");
}

// PowerShell's single quotes, in which only `'` is special, doubled.
function powershellQuoted(arg) {
  return "'" + arg.replace(/'/g, "''") + "'";
}

// cmd.exe, as cross-spawn escapes an argument: the C runtime's quoting
// (backslashes before a quote doubled, the quote escaped, trailing
// backslashes doubled), the whole in double quotes, and then every character
// cmd itself reads, the quotes among them, behind a caret.
function cmdQuoted(arg) {
  var crt = arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1");
  return cmdMetaEscaped('"' + crt + '"');
}

// Every character cmd reads, behind a caret.
function cmdMetaEscaped(text) {
  return text.replace(/([()\][%!^"`<>&|;, *?])/g, "^$1");
}

function toBytes(buffer) {
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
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
  var given = {};
  for (var i = 0; i < envKeys.length; i++) {
    given[envKeys[i]] = envValues[i];
  }

  var shell =
    shellChoice === 0 ? false : shellChoice === 1 ? true : shellValue;

  var cmdOptions = {
    encoding: "buffer",
    timeout: runDuration,
    cwd: inheritCwd ? process.cwd() : cwd,
    env:
      envOption === 0
        ? process.env
        : envOption === 1
          ? Object.assign({}, process.env, given)
          : given,
    maxBuffer: maxBuffer,
    shell: shell,
  };

  function cmdCallback(err, stdout, stderr) {
    if (err == null) {
      succeed(makeSuccess(toBytes(stdout), toBytes(stderr)));
    } else if (typeof err.errno === "undefined") {
      // errno only exists on system errors, so the program was run. Its exit
      // code is a number only when it exited. Too much output leaves the
      // string ERR_CHILD_PROCESS_STDIO_MAXBUFFER; node's own kill, the
      // timeout's, sets `killed`; any other signal only `signal`. Each was
      // an exit code of -1, and a cut output looked like a failed program
      // (node#75; geng-lang gren-open-issues.md §GI11, Dnene132).
      var kind =
        err.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
          ? 3
          : err.killed
            ? 1
            : typeof err.code === "number"
              ? 0
              : 2;
      fail(
        makeProgramError(
          kind,
          typeof err.code === "number" ? err.code : -1,
          typeof err.signal === "string" ? err.signal : "",
          toBytes(stdout),
          toBytes(stderr),
        ),
      );
    } else {
      fail(makeInitError(err.path, err.spawnargs, err.code));
    }
  }

  var subProc;

  // Node throws, rather than calling back, for what it refuses before it
  // starts anything: a NUL in an argument, a maxBuffer out of range, and on
  // Windows a .cmd or .bat run without a shell (EINVAL). That is the task's
  // InitError, as it is `spawn`'s, not the end of the program (node#80;
  // geng-lang releasing.md RL20, row 01).
  try {
    if (shell) {
      subProc = childProcess.execFile(
        commandLine(program, args, shell, cmdOptions.cwd),
        cmdOptions,
        cmdCallback,
      );
    } else {
      subProc = childProcess.execFile(program, args, cmdOptions, cmdCallback);
    }
  } catch (e) {
    fail(makeInitError(program, args, e.code || ""));
    return function () {};
  }

  return function () {
    subProc.kill();
  };
}

// SPAWN

// The task completes when node reports the process started, and fails with the
// program, the arguments and node's code when it reports that it could not be.
// A child is its node process and its exit code, once it has one, with the
// tasks still waiting for it. Without a shell the program and its arguments
// are passed apart, as `run` passes them: joined, they named a program that
// does not exist.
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
  var given = {};
  for (var i = 0; i < envKeys.length; i++) {
    given[envKeys[i]] = envValues[i];
  }

  var shell =
    shellChoice === 0 ? false : shellChoice === 1 ? true : shellValue;

  var options = {
    cwd: inheritCwd ? process.cwd() : cwd,
    env:
      envOption === 0
        ? process.env
        : envOption === 1
          ? Object.assign({}, process.env, given)
          : given,
    timeout: runDuration,
    shell: shell,
    stdio: kind === 0 ? "inherit" : kind === 1 ? "pipe" : "ignore",
    detached: kind === 3 && process.platform === "win32",
  };

  var subproc;
  try {
    subproc = shell
      ? childProcess.spawn(commandLine(program, args, shell, options.cwd), [], options)
      : childProcess.spawn(program, args, options);
  } catch (e) {
    fail(makeError(program, args, e.code || ""));
    return;
  }

  var child = { subproc: subproc, ended: null, waiting: [] };
  var started = false;

  subproc.on("spawn", function () {
    started = true;
    if (kind === 3) {
      subproc.unref();
    }
    succeed(
      kind === 1
        ? build(
            child,
            true,
            stream.Writable.toWeb(subproc.stdin),
            stream.Readable.toWeb(subproc.stdout),
            stream.Readable.toWeb(subproc.stderr),
          )
        : build(child, false, null, null, null),
    );
  });

  subproc.on("error", function (e) {
    if (!started) {
      fail(makeError(program, args, e.code || ""));
    }
  });

  // How it ended, as node says it: a code, or the signal that ended it
  // (Dnene138). `waitForExit` hands both to the Geng side.
  subproc.on("exit", function (code, signal) {
    child.ended = {
      code: typeof code === "number" ? code : -1,
      signal: typeof signal === "string" ? signal : "",
    };
    var waiting = child.waiting;
    child.waiting = [];
    waiting.forEach(function (answer) {
      answer(child.ended);
    });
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

function kill(child, succeed, fail) {
  if (child.ended === null) {
    child.subproc.kill();
  }
  succeed();
}
