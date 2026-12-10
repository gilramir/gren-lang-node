// FileSystem's externs in a simulation build (geng-lang m4-simulation.md
// §SM15): a file system in memory, which starts with `/`, the home directory,
// the working directory under it and `/tmp`, all empty, and is a run's own.
//
// Each operation takes effect when it completes, as an event at the time it was
// asked for, so the engine chooses the order of operations that are under way
// at once: two tasks that read and write one file interleave as they could on
// a real disk. Failures carry node's codes and messages, so a program's error
// handling sees what it would. Paths, file handles, links, modes, times and
// streams of a file are here (§SM15, §SM18); ownership and watching are not,
// and a program that reaches one is refused when it is built. While a run may
// have a fault, an operation may fail as the real one can, leaving what the
// real one leaves (§SM21).

var simHome = "/home/simulation";
var simCwd = "/home/simulation/work";
var simTmp = "/tmp";
var simDevNull = "/dev/null";
var temporaries = 0;

// A node is { kind: "file", bytes }, { kind: "dir", entries } or { kind:
// "link", target }, each with a mode and times; `entries` maps a name to a
// node. A hard link is one node under two names.
function simNode(kind) {
  var t = _GengSim.start + _GengSim.now();
  var node = { kind: kind, mode: kind === "dir" ? 0o755 : kind === "link" ? 0o777 : 0o644, mtime: t, ctime: t, atime: t, birth: t };
  if (kind === "dir") node.entries = new Map();
  else if (kind === "file") node.bytes = new Uint8Array(0);
  return node;
}

var simRoot = simNode("dir");

function simMakeDirs(pathString) {
  var node = simRoot;
  simParts(pathString).forEach(function (part) {
    if (!node.entries.has(part)) node.entries.set(part, simNode("dir"));
    node = node.entries.get(part);
  });
}
simMakeDirs(simCwd);
simMakeDirs(simTmp);
simMakeDirs("/dev");
simRoot.entries.get("dev").entries.set("null", simNode("file"));

// SEEDED FILES (§SM23, Dgmk67): a simulation may start with a host
// directory's files in a simulated one (`Simulation.withFiles`). The host's
// tree is read once in the process that runs the simulation, the first time a
// run asks for it, and each run is given a copy of its own, so that runs
// repeat while the host directory does not change. Files, directories and
// symbolic links are copied, with their permissions; their times are the
// run's start, as a node made in the run has; anything else is left out.
function simHostTree(host) {
  var cache = globalThis.__gengSimHostTrees || (globalThis.__gengSimHostTrees = new Map());
  var fs = require("node:fs");
  var path = require("node:path");
  var absolute = path.resolve(host);
  if (cache.has(absolute)) return cache.get(absolute);
  // The directory itself may be a link to one; what is in it is copied as it is.
  var root = fs.realpathSync(absolute);
  var read = function (p) {
    var st = fs.lstatSync(p);
    if (st.isSymbolicLink()) return { kind: "link", mode: 0o777, target: fs.readlinkSync(p) };
    if (st.isDirectory()) {
      return {
        kind: "dir",
        mode: st.mode & 0o777,
        entries: fs.readdirSync(p).sort().map(function (name) { return [name, read(path.join(p, name))]; })
          .filter(function (entry) { return entry[1] !== null; }),
      };
    }
    if (st.isFile()) {
      var b = fs.readFileSync(p);
      return { kind: "file", mode: st.mode & 0o777, bytes: new Uint8Array(b.buffer, b.byteOffset, b.byteLength) };
    }
    return null;
  };
  var tree = read(root);
  if (tree === null || tree.kind !== "dir") throw new Error(absolute + " is not a directory");
  cache.set(absolute, tree);
  return tree;
}

function simPlant(tree) {
  var node = simNode(tree.kind);
  node.mode = tree.mode;
  if (tree.kind === "file") node.bytes = tree.bytes.slice();
  else if (tree.kind === "link") node.target = tree.target;
  else tree.entries.forEach(function (entry) { node.entries.set(entry[0], simPlant(entry[1])); });
  return node;
}

// The host directory's files put in the simulated one, made with its parents
// if need be; what is there already of the same name is replaced. Null, or
// why it could not be done.
_GengSim.seedFiles = function (host, simulated) {
  var tree;
  try {
    tree = simHostTree(host);
  } catch (e) {
    return "the files of " + host + " could not be read: " + ((e && e.message) || e);
  }
  var parts = simParts(simulated);
  var node = simRoot;
  for (var i = 0; i < parts.length; i++) {
    var next = node.entries.get(parts[i]);
    if (next === undefined || next.kind !== "dir") {
      next = simNode("dir");
      node.entries.set(parts[i], next);
    }
    node = next;
  }
  tree.entries.forEach(function (entry) { node.entries.set(entry[0], simPlant(entry[1])); });
  return null;
};

// The absolute form of a path, with `.` and `..` resolved, as a list of names.
function simParts(pathString) {
  return simResolve(pathString.startsWith("/") ? [] : simParts0(simCwd), pathString);
}

function simParts0(absolute) {
  return absolute.split("/").filter(function (p) { return p !== ""; });
}

// A path read from the directory `base`, as a list of names.
function simResolve(base, pathString) {
  var parts = pathString.startsWith("/") ? [] : base.slice();
  pathString.split("/").forEach(function (part) {
    if (part === "" || part === ".") return;
    if (part === "..") parts.pop();
    else parts.push(part);
  });
  return parts;
}

function simJoin(parts) {
  return "/" + parts.join("/");
}

// node's error: an Error whose message is the code, what it means, the call,
// and the path or paths, `'old' -> 'new'` for a call that names two.
// `pathString` null leaves the path out, as node does for a read of a
// directory. A stream that fails with one prints it as node's does.
function SimError(code, text, syscall, pathString, second) {
  var error = new Error(
    code + ": " + text + ", " + syscall +
      (pathString === null ? "" : " '" + pathString + "'" + (second === undefined ? "" : " -> '" + second + "'")),
  );
  error.code = code;
  error.simulated = true;
  return error;
}

var simTexts = {
  ENOENT: "no such file or directory",
  ENOTDIR: "not a directory",
  EISDIR: "illegal operation on a directory",
  EEXIST: "file already exists",
  ENOTEMPTY: "directory not empty",
  EACCES: "permission denied",
  EINVAL: "invalid argument",
  EBADF: "bad file descriptor",
  ELOOP: "too many symbolic links encountered",
  EPERM: "operation not permitted",
  EIO: "i/o error",
  ENOSPC: "no space left on device",
  EMFILE: "too many open files",
};

// FAULTS (§SM21)

// How each operation fails when a fault is chosen for it: node's code and the
// call it names. A read fails with EIO, a call that takes space with ENOSPC,
// an open with EMFILE. A fault does nothing, except where the real failure
// leaves something done (`partial` in `simOperation`): a writeFile empties the
// file before it writes, and a close lets go of the descriptor whether or not
// it answers an error, as Linux's does.
var simFaultCalls = {
  readFile: ["EIO", "read"],
  writeFile: ["ENOSPC", "write"],
  appendFile: ["ENOSPC", "write"],
  access: ["EIO", "access"],
  remove: ["EIO", "rm"],
  unlink: ["EIO", "unlink"],
  makeDirectory: ["ENOSPC", "mkdir"],
  listDirectory: ["EIO", "scandir"],
  realPath: ["EIO", "realpath"],
  makeTempDirectory: ["ENOSPC", "mkdtemp"],
  move: ["EIO", "rename"],
  copyFile: ["ENOSPC", "copyfile"],
  truncate: ["EIO", "ftruncate"],
  metadata: ["EIO", "stat"],
  changeAccess: ["EIO", "chmod"],
  changeTimes: ["EIO", "utime"],
  hardLink: ["ENOSPC", "link"],
  softLink: ["ENOSPC", "symlink"],
  readLink: ["EIO", "readlink"],
  open: ["EMFILE", "open"],
  close: ["EIO", "close"],
  read: ["EIO", "read"],
  write: ["ENOSPC", "write"],
  sync: ["EIO", "fsync"],
};

// The error a fault in `label` answers; a call on a handle names no path, as
// node's do not, and neither do writeFile's and readFile's, which fail in the
// write or read after the open.
function simFaultError(label, pathString) {
  var call = simFaultCalls[label];
  var named = !pathString.startsWith("fd ") && label !== "readFile" && label !== "writeFile" && label !== "appendFile";
  return new SimError(call[0], simTexts[call[0]], call[1], named ? pathString : null);
}

function simFail(code, syscall, pathString, second) {
  throw new SimError(code, simTexts[code] || code, syscall, pathString, second);
}

// The node at a path, and its parent's: missing names are null; a name under a
// file is ENOTDIR. A symbolic link on the way is followed, and the last name's
// only when `follow` is not false, as lstat, readlink, unlink and rm do not;
// `parts` is the path as it was resolved.
function simLookup(pathString, syscall, follow) {
  var parts = simParts(pathString);
  var hops = 0;
  for (;;) {
    var node = simRoot;
    var parent = null;
    var resolved = true;
    for (var i = 0; i < parts.length; i++) {
      if (node.kind !== "dir") simFail("ENOTDIR", syscall, pathString);
      parent = node;
      node = node.entries.get(parts[i]) || null;
      if (node === null) {
        if (i < parts.length - 1) simFail("ENOENT", syscall, pathString);
        break;
      }
      if (node.kind === "link" && (i < parts.length - 1 || follow !== false)) {
        if (++hops > 40) simFail("ELOOP", syscall, pathString);
        parts = simResolve(parts.slice(0, i), node.target).concat(parts.slice(i + 1));
        resolved = false;
        break;
      }
    }
    if (resolved) return { node: node, parent: parent, name: parts[parts.length - 1], parts: parts };
  }
}

function simExisting(pathString, syscall, follow) {
  var found = simLookup(pathString, syscall, follow);
  if (found.node === null) simFail("ENOENT", syscall, pathString);
  return found;
}

function simTouch(node) {
  node.mtime = node.ctime = _GengSim.start + _GengSim.now();
}

// An operation as an event: it takes effect when it fires, and answers then.
// While the run may have a fault, it may fail instead (§SM21), doing only
// `partial`, what the real call has done by the time it fails.
function simOperation(label, pathString, run, succeed, fail, makeError, partial) {
  return _GengSim.at(
    0,
    function () {
      if (_GengSim.fault("FileSystem." + label + " " + JSON.stringify(pathString))) {
        if (partial !== undefined) {
          try {
            partial();
          } catch (e) {
            if (!(e && e.simulated)) throw e;
          }
        }
        var error = simFaultError(label, pathString);
        fail(makeError(error.code, error.message));
        return;
      }
      var result;
      try {
        result = run();
      } catch (e) {
        if (e && e.simulated) {
          fail(makeError(e.code, e.message));
          return;
        }
        throw e;
      }
      succeed(result);
    },
    "FileSystem." + label + " " + JSON.stringify(pathString),
  );
}

// node's entity kinds as the real file numbers them: a file 0, a directory 1,
// a symbolic link 4.
function simKind(node) {
  return node.kind === "dir" ? 1 : node.kind === "link" ? 4 : 0;
}

function readFile(makeError, pathString, succeed, fail) {
  return simOperation("readFile", pathString, function () {
    var found = simExisting(pathString, "open");
    if (found.node.kind === "dir") simFail("EISDIR", "read", null);
    return new Uint8Array(found.node.bytes);
  }, succeed, fail, makeError);
}

// The file a write opens: made when it is not there, emptied when the write
// replaces it.
function simOpenForWrite(pathString, append) {
  var found = simLookup(pathString, "open");
  if (found.parent === null) simFail("EISDIR", "open", pathString);
  if (found.parent.kind !== "dir") simFail("ENOTDIR", "open", pathString);
  var node = found.node;
  if (node !== null && node.kind === "dir") simFail("EISDIR", "open", pathString);
  if (node === null) {
    node = simNode("file");
    found.parent.entries.set(found.name, node);
    simTouch(found.parent);
  }
  if (!append) {
    node.bytes = new Uint8Array(0);
    simTouch(node);
  }
  return node;
}

function simWrite(label, pathString, data, append, succeed, fail, makeError) {
  return simOperation(label, pathString, function () {
    var node = simOpenForWrite(pathString, append);
    var bytes = new Uint8Array(data.byteLength === undefined ? data.length : data.byteLength);
    bytes.set(new Uint8Array(data.buffer || data, data.byteOffset || 0, bytes.length));
    if (append) {
      var joined = new Uint8Array(node.bytes.length + bytes.length);
      joined.set(node.bytes, 0);
      joined.set(bytes, node.bytes.length);
      node.bytes = joined;
    } else {
      node.bytes = bytes;
    }
    simTouch(node);
  }, succeed, fail, makeError, function () {
    // A fault comes in the write, after the open: the file is there, and a
    // writeFile has emptied it.
    simOpenForWrite(pathString, append);
  });
}

function writeFile(makeError, data, pathString, succeed, fail) {
  return simWrite("writeFile", pathString, data, false, function () { succeed(); }, fail, makeError);
}

function appendFile(makeError, data, pathString, succeed, fail) {
  return simWrite("appendFile", pathString, data, true, function () { succeed(); }, fail, makeError);
}

function access(makeError, read, write, execute, pathString, succeed, fail) {
  return simOperation("access", pathString, function () {
    var node = simExisting(pathString, "access").node;
    if ((read && !(node.mode & 0o400)) || (write && !(node.mode & 0o200)) || (execute && !(node.mode & 0o100))) {
      simFail("EACCES", "access", pathString);
    }
  }, function () { succeed(); }, fail, makeError);
}

function remove(makeError, recursive, pathString, succeed, fail) {
  return simOperation("remove", pathString, function () {
    var found = simExisting(pathString, "lstat", false);
    if (found.node.kind === "dir" && !recursive) {
      var e = new SimError("ERR_FS_EISDIR", "", "", null);
      e.message = "Path is a directory: rm returned EISDIR (is a directory) " + pathString;
      throw e;
    }
    if (found.parent === null) simFail("EINVAL", "rm", pathString);
    found.parent.entries.delete(found.name);
    simTouch(found.parent);
  }, function () { succeed(); }, fail, makeError);
}

function unlink(makeError, pathString, succeed, fail) {
  return simOperation("unlink", pathString, function () {
    var found = simExisting(pathString, "unlink", false);
    if (found.node.kind === "dir") simFail("EISDIR", "unlink", pathString);
    found.parent.entries.delete(found.name);
    simTouch(found.parent);
  }, function () { succeed(); }, fail, makeError);
}

function makeDirectory(makeError, recursive, pathString, succeed, fail) {
  return simOperation("makeDirectory", pathString, function () {
    var parts = simParts(pathString);
    var node = simRoot;
    for (var i = 0; i < parts.length; i++) {
      var next = node.entries.get(parts[i]) || null;
      var last = i === parts.length - 1;
      if (next === null) {
        if (!last && !recursive) simFail("ENOENT", "mkdir", pathString);
        next = simNode("dir");
        node.entries.set(parts[i], next);
        simTouch(node);
      } else if (next.kind !== "dir") {
        simFail(last ? "EEXIST" : "ENOTDIR", "mkdir", pathString);
      } else if (last && !recursive) {
        simFail("EEXIST", "mkdir", pathString);
      }
      node = next;
    }
  }, function () { succeed(); }, fail, makeError);
}

// node lists a directory in the file system's order, which is neither sorted
// nor the same on every machine, so a program that depends on it works on one
// and not another. A listing of two or more is in name order or its reverse,
// a choice, which the search explores (§SM19).
function listDirectory(build, makeError, pathString, succeed, fail) {
  return simOperation("listDirectory", pathString, function () {
    var node = simExisting(pathString, "scandir").node;
    if (node.kind !== "dir") simFail("ENOTDIR", "scandir", pathString);
    var names = Array.from(node.entries.keys()).sort();
    if (names.length > 1 && _GengSim.choose(2) === 1) names.reverse();
    return build(names, names.map(function (n) { return simKind(node.entries.get(n)); }));
  }, succeed, fail, makeError);
}

function realpath(makeError, pathString, succeed, fail) {
  return simOperation("realPath", pathString, function () {
    // node walks the path with lstat, and names the absolute one.
    var found = simLookup(pathString, "lstat");
    if (found.node === null) simFail("ENOENT", "lstat", simJoin(found.parts));
    return simJoin(found.parts);
  }, succeed, fail, makeError);
}

function mkdtemp(makeError, prefix, succeed, fail) {
  var template = simTmp + "/" + prefix;
  return simOperation("makeTempDirectory", template, function () {
    temporaries++;
    var made = template + String(temporaries).padStart(6, "0");
    var found = simLookup(made, "mkdtemp");
    if (found.parent === null || found.parent.kind !== "dir") simFail("ENOENT", "mkdtemp", template + "XXXXXX");
    found.parent.entries.set(found.name, simNode("dir"));
    return made;
  }, succeed, fail, function (code, message) { return makeError(template, code, message); });
}

function rename(makeError, oldPath, newPath, succeed, fail) {
  return simOperation("move", oldPath, function () {
    var fail2 = function (code) { simFail(code, "rename", oldPath, newPath); };
    var from = simLookup(oldPath, "rename", false);
    if (from.node === null) fail2("ENOENT");
    var to = simLookup(newPath, "rename", false);
    if (to.parent === null || to.parent.kind !== "dir") fail2("ENOENT");
    if (to.node !== null) {
      if (to.node.kind === "dir" && from.node.kind !== "dir") fail2("EISDIR");
      if (to.node.kind !== "dir" && from.node.kind === "dir") fail2("ENOTDIR");
      if (to.node.kind === "dir" && to.node.entries.size > 0 && to.node !== from.node) fail2("ENOTEMPTY");
    }
    var inside = to.parts.length > from.parts.length && from.parts.every(function (p, i) { return to.parts[i] === p; });
    if (from.node.kind === "dir" && inside) fail2("EINVAL");
    from.parent.entries.delete(from.name);
    to.parent.entries.set(to.name, from.node);
    simTouch(from.parent);
    simTouch(to.parent);
  }, function () { succeed(); }, fail, makeError);
}

function copyFile(makeError, src, dest, succeed, fail) {
  return simOperation("copyFile", src, function () {
    var fail2 = function (code) { simFail(code, "copyfile", src, dest); };
    var from = simLookup(src, "copyfile");
    if (from.node === null) fail2("ENOENT");
    if (from.node.kind === "dir") fail2("EISDIR");
    var to = simLookup(dest, "copyfile");
    if (to.parent === null || to.parent.kind !== "dir") fail2("ENOENT");
    if (to.node !== null && to.node.kind === "dir") fail2("EISDIR");
    var node = simNode("file");
    node.bytes = new Uint8Array(from.node.bytes);
    to.parent.entries.set(to.name, node);
    simTouch(to.parent);
  }, function () { succeed(); }, fail, makeError);
}

function truncate(makeError, length, pathString, succeed, fail) {
  return simOperation("truncate", pathString, function () {
    var node = simExisting(pathString, "open").node;
    if (node.kind === "dir") simFail("EISDIR", "open", pathString);
    var bytes = new Uint8Array(Number(length));
    bytes.set(node.bytes.subarray(0, Math.min(node.bytes.length, bytes.length)));
    node.bytes = bytes;
    simTouch(node);
  }, function () { succeed(); }, fail, makeError);
}

function simMetadata(makeMetadata, node) {
  var size = node.kind === "dir" ? 4096 : node.kind === "link" ? node.target.length : node.bytes.length;
  return makeMetadata(simKind(node), 1, 1000, 1000, size, 4096, Math.ceil(size / 512), Math.floor(node.atime), Math.floor(node.mtime), Math.floor(node.ctime), Math.floor(node.birth));
}

function stat(makeMetadata, makeError, pathString, succeed, fail) {
  return simOperation("metadata", pathString, function () {
    return simMetadata(makeMetadata, simExisting(pathString, "stat").node);
  }, succeed, fail, makeError);
}

function lstat(makeMetadata, makeError, pathString, succeed, fail) {
  return simOperation("metadata", pathString, function () {
    return simMetadata(makeMetadata, simExisting(pathString, "lstat", false).node);
  }, succeed, fail, makeError);
}

function homeDir(succeed, fail) {
  succeed(simHome);
}

function currentWorkingDirectory(succeed, fail) {
  succeed(simCwd);
}

function tmpDir(succeed, fail) {
  succeed(simTmp);
}

function devNull(succeed, fail) {
  succeed(simDevNull);
}

// MODES AND TIMES

function chmod(makeError, mode, pathString, succeed, fail) {
  return simOperation("changeAccess", pathString, function () {
    var node = simExisting(pathString, "chmod").node;
    node.mode = parseInt(mode, 8) & 0o7777;
    node.ctime = _GengSim.start + _GengSim.now();
  }, function () { succeed(); }, fail, makeError);
}

// Seconds since the epoch, as `Int64`s.
function simSetTimes(node, atime, mtime) {
  node.atime = Number(atime) * 1000;
  node.mtime = Number(mtime) * 1000;
  node.ctime = _GengSim.start + _GengSim.now();
}

function utimes(makeError, atime, mtime, pathString, succeed, fail) {
  return simOperation("changeTimes", pathString, function () {
    simSetTimes(simExisting(pathString, "utime").node, atime, mtime);
  }, function () { succeed(); }, fail, makeError);
}

function lutimes(makeError, atime, mtime, pathString, succeed, fail) {
  return simOperation("changeTimes", pathString, function () {
    simSetTimes(simExisting(pathString, "lutime", false).node, atime, mtime);
  }, function () { succeed(); }, fail, makeError);
}

// LINKS

// A hard link: the node under a second name. A directory cannot have one.
function link(makeError, src, dest, succeed, fail) {
  return simOperation("hardLink", src, function () {
    var from = simLookup(src, "link", false);
    if (from.node === null) simFail("ENOENT", "link", src, dest);
    if (from.node.kind === "dir") simFail("EPERM", "link", src, dest);
    var to = simLookup(dest, "link", false);
    if (to.parent === null || to.parent.kind !== "dir") simFail("ENOENT", "link", src, dest);
    if (to.node !== null) simFail("EEXIST", "link", src, dest);
    to.parent.entries.set(to.name, from.node);
    simTouch(to.parent);
  }, function () { succeed(); }, fail, makeError);
}

// A symbolic link at `dest` naming `src`, which need not exist.
function symlink(makeError, src, dest, succeed, fail) {
  return simOperation("softLink", dest, function () {
    var to = simLookup(dest, "symlink", false);
    if (to.parent === null || to.parent.kind !== "dir") simFail("ENOENT", "symlink", src, dest);
    if (to.node !== null) simFail("EEXIST", "symlink", src, dest);
    var node = simNode("link");
    node.target = src;
    to.parent.entries.set(to.name, node);
    simTouch(to.parent);
  }, function () { succeed(); }, fail, makeError);
}

function readLink(makeError, pathString, succeed, fail) {
  return simOperation("readLink", pathString, function () {
    var node = simExisting(pathString, "readlink", false).node;
    if (node.kind !== "link") simFail("EINVAL", "readlink", pathString);
    return node.target;
  }, succeed, fail, makeError);
}

// HANDLES

// An open file: its node, and whether it may be read and written. The node
// stays the handle's when its name is removed, as an open file does.
var simHandles = new Map();
var simNextHandle = 3;

function simHandle(fd, syscall) {
  var handle = simHandles.get(fd);
  if (handle === undefined) simFail("EBADF", syscall, null);
  return handle;
}

// The flags FileHandle opens with: r, r+, w, w+, wx, wx+.
function open(makeError, access, pathString, succeed, fail) {
  return simOperation("open", pathString, function () {
    var readable = access.startsWith("r") || access.endsWith("+");
    var writable = access !== "r";
    var creates = access.startsWith("w");
    var exclusive = access.indexOf("x") >= 0;
    var found = simLookup(pathString, "open");
    var node = found.node;
    if (node === null) {
      if (!creates) simFail("ENOENT", "open", pathString);
      if (found.parent === null || found.parent.kind !== "dir") simFail("ENOENT", "open", pathString);
      node = simNode("file");
      found.parent.entries.set(found.name, node);
      simTouch(found.parent);
    } else {
      if (exclusive) simFail("EEXIST", "open", pathString);
      if (node.kind === "dir" && writable) simFail("EISDIR", "open", pathString);
      if (creates) {
        node.bytes = new Uint8Array(0);
        simTouch(node);
      }
    }
    var fd = simNextHandle++;
    simHandles.set(fd, { node: node, readable: readable, writable: writable });
    return fd;
  }, succeed, fail, makeError);
}

function close(makeError, fd, succeed, fail) {
  return simOperation("close", "fd " + fd, function () {
    simHandle(fd, "close");
    simHandles.delete(fd);
  }, function () { succeed(); }, fail, makeError, function () {
    // Linux lets go of the descriptor whether or not close answers an error.
    simHandles.delete(fd);
  });
}

// From `offset`, `length` bytes, or to the end when it is negative.
function readFromOffset(makeError, fd, offset, length, succeed, fail) {
  return simOperation("read", "fd " + fd, function () {
    var handle = simHandle(fd, "read");
    if (!handle.readable) simFail("EBADF", "read", null);
    if (handle.node.kind === "dir") simFail("EISDIR", "read", null);
    var from = Math.min(Math.max(0, Number(offset)), handle.node.bytes.length);
    var to = length < 0 ? handle.node.bytes.length : Math.min(handle.node.bytes.length, from + length);
    return handle.node.bytes.slice(from, to);
  }, succeed, fail, makeError);
}

// At `offset`, past the end if need be, the gap zeros.
function simWriteAt(node, at, bytes) {
  var end = at + bytes.length;
  if (end > node.bytes.length) {
    var grown = new Uint8Array(end);
    grown.set(node.bytes, 0);
    node.bytes = grown;
  }
  node.bytes.set(bytes, at);
  simTouch(node);
}

function simCopy(data) {
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
}

function writeFromOffset(makeError, fd, offset, bytes, succeed, fail) {
  return simOperation("write", "fd " + fd, function () {
    var handle = simHandle(fd, "write");
    if (!handle.writable) simFail("EBADF", "write", null);
    simWriteAt(handle.node, Math.max(0, Number(offset)), simCopy(bytes));
  }, function () { succeed(); }, fail, makeError);
}

function ftruncate(makeError, len, fd, succeed, fail) {
  return simOperation("truncate", "fd " + fd, function () {
    var handle = simHandle(fd, "ftruncate");
    if (!handle.writable) simFail("EINVAL", "ftruncate", null);
    var bytes = new Uint8Array(Number(len));
    bytes.set(handle.node.bytes.subarray(0, Math.min(handle.node.bytes.length, bytes.length)));
    handle.node.bytes = bytes;
    simTouch(handle.node);
  }, function () { succeed(); }, fail, makeError);
}

function fstat(makeMetadata, makeError, fd, succeed, fail) {
  return simOperation("metadata", "fd " + fd, function () {
    return simMetadata(makeMetadata, simHandle(fd, "fstat").node);
  }, succeed, fail, makeError);
}

function fchmod(makeError, mode, fd, succeed, fail) {
  return simOperation("changeAccess", "fd " + fd, function () {
    var node = simHandle(fd, "fchmod").node;
    node.mode = parseInt(mode, 8) & 0o7777;
    node.ctime = _GengSim.start + _GengSim.now();
  }, function () { succeed(); }, fail, makeError);
}

function futimes(makeError, atime, mtime, fd, succeed, fail) {
  return simOperation("changeTimes", "fd " + fd, function () {
    simSetTimes(simHandle(fd, "futime").node, atime, mtime);
  }, function () { succeed(); }, fail, makeError);
}

// Nothing to flush: the file system is memory.
function fsync(makeError, fd, succeed, fail) {
  return simOperation("sync", "fd " + fd, function () {
    simHandle(fd, "fsync");
  }, function () { succeed(); }, fail, makeError);
}

function fdatasync(makeError, fd, succeed, fail) {
  return simOperation("sync", "fd " + fd, function () {
    simHandle(fd, "fdatasync");
  }, function () { succeed(); }, fail, makeError);
}

// STREAMS

// A readable of the file's bytes from `start` to `end`, inclusive, or to the
// end when `end` is -1, in node's 64 KiB chunks. The file is opened at the
// first read, and a failure to open it is the stream's, as node reports one.
function readFileStream(makeError, start, end, pathString, succeed, fail) {
  var readable = new _GengSim.streams.Readable(1);
  var bytes = null;
  var at = 0;
  readable.onSpace = function () {
    while (readable.state === "open" && !readable.full()) {
      if (bytes === null) {
        try {
          var node = simExisting(pathString, "open").node;
          if (node.kind === "dir") simFail("EISDIR", "read", null);
          var last = end === -1 ? node.bytes.length : Math.min(node.bytes.length, end + 1);
          bytes = node.bytes.slice(Math.min(start, last), last);
        } catch (e) {
          if (!(e && e.simulated)) throw e;
          readable.error(e);
          return;
        }
      }
      if (at >= bytes.length) {
        readable.close();
        return;
      }
      if (_GengSim.fault("FileSystem.readFileStream " + JSON.stringify(pathString) + " at " + at)) {
        readable.error(new SimError("EIO", simTexts.EIO, "read", null));
        return;
      }
      readable.push(bytes.slice(at, at + 65536));
      at += 65536;
    }
  };
  succeed(readable);
}

// A writable into the file: from its start, emptying it (`pos` 0); at its
// end (-1); or from `pos`, the rest replaced by what is written. The file is
// opened when the stream is made, and a failure to open it fails the stream.
function writeFileStream(makeError, pos, pathString, succeed, fail) {
  var node = null;
  var at = 0;
  var written = 0;
  var writable = new _GengSim.streams.Writable(1, {
    write: function (chunk, ok, failed) {
      if (_GengSim.fault("FileSystem.writeFileStream " + JSON.stringify(pathString) + " at " + at)) {
        failed(new SimError("ENOSPC", simTexts.ENOSPC, "write", null));
        return;
      }
      var bytes = simCopy(chunk);
      simWriteAt(node, pos === -1 ? node.bytes.length : at, bytes);
      at += bytes.length;
      written += bytes.length;
      ok();
    },
    close: function (ok, failed) {
      if (pos > 0) {
        node.bytes = node.bytes.slice(0, pos + written);
      }
      ok();
    },
    abort: function () {},
  });
  try {
    var found = simLookup(pathString, "open");
    node = found.node;
    if (node === null) {
      if (pos > 0) simFail("ENOENT", "open", pathString);
      if (found.parent === null || found.parent.kind !== "dir") simFail("ENOENT", "open", pathString);
      node = simNode("file");
      found.parent.entries.set(found.name, node);
      simTouch(found.parent);
    } else if (node.kind === "dir") {
      simFail("EISDIR", "open", pathString);
    } else if (pos === 0) {
      node.bytes = new Uint8Array(0);
    }
    at = pos > 0 ? pos : 0;
  } catch (e) {
    if (!(e && e.simulated)) throw e;
    writable.error(e);
  }
  succeed(writable);
}
