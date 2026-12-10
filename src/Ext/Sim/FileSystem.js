// FileSystem's externs in a simulation build (geng-lang m4-simulation.md
// §SM15): a file system in memory, which starts with `/`, the home directory,
// the working directory under it and `/tmp`, all empty, and is a run's own.
//
// Each operation takes effect when it completes, as an event at the time it was
// asked for, so the engine chooses the order of operations that are under way
// at once: two tasks that read and write one file interleave as they could on
// a real disk. Failures carry node's codes and messages, so a program's error
// handling sees what it would. Only the operations real programs use are here
// (§SM15 measured the compiler's): file handles, links, ownership, times and
// watching are not, and a program that reaches one is refused when it is
// built.

var simHome = "/home/simulation";
var simCwd = "/home/simulation/work";
var simTmp = "/tmp";
var simDevNull = "/dev/null";
var temporaries = 0;

// A node is { kind: "file", bytes, mode, times } or { kind: "dir", entries,
// mode, times }; `entries` maps a name to a node.
function simNode(kind) {
  var t = _GengSim.start + _GengSim.now();
  var node = { kind: kind, mode: kind === "dir" ? 0o755 : 0o644, mtime: t, ctime: t, atime: t, birth: t };
  if (kind === "dir") node.entries = new Map();
  else node.bytes = new Uint8Array(0);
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

// The absolute form of a path, with `.` and `..` resolved, as a list of names.
function simParts(pathString) {
  var full = pathString.startsWith("/") ? pathString : simCwd + "/" + pathString;
  var parts = [];
  full.split("/").forEach(function (part) {
    if (part === "" || part === ".") return;
    if (part === "..") parts.pop();
    else parts.push(part);
  });
  return parts;
}

function simJoin(parts) {
  return "/" + parts.join("/");
}

// node's message: the code, what it means, the call, and the path or paths,
// `'old' -> 'new'` for a call that names two. `pathString` null leaves the
// path out, as node does for a read of a directory.
function SimError(code, text, syscall, pathString, second) {
  this.code = code;
  this.message =
    code + ": " + text + ", " + syscall +
    (pathString === null ? "" : " '" + pathString + "'" + (second === undefined ? "" : " -> '" + second + "'"));
}

var simTexts = {
  ENOENT: "no such file or directory",
  ENOTDIR: "not a directory",
  EISDIR: "illegal operation on a directory",
  EEXIST: "file already exists",
  ENOTEMPTY: "directory not empty",
  EACCES: "permission denied",
  EINVAL: "invalid argument",
};

function simFail(code, syscall, pathString, second) {
  throw new SimError(code, simTexts[code] || code, syscall, pathString, second);
}

// The node at a path, and its parent's: missing names are null; a name under a
// file is ENOTDIR.
function simLookup(pathString, syscall) {
  var parts = simParts(pathString);
  var node = simRoot;
  var parent = null;
  for (var i = 0; i < parts.length; i++) {
    if (node.kind !== "dir") simFail("ENOTDIR", syscall, pathString);
    parent = node;
    node = node.entries.get(parts[i]) || null;
    if (node === null && i < parts.length - 1) simFail("ENOENT", syscall, pathString);
  }
  return { node: node, parent: parent, name: parts[parts.length - 1], parts: parts };
}

function simExisting(pathString, syscall) {
  var found = simLookup(pathString, syscall);
  if (found.node === null) simFail("ENOENT", syscall, pathString);
  return found;
}

function simTouch(node) {
  node.mtime = node.ctime = _GengSim.start + _GengSim.now();
}

// An operation as an event: it takes effect when it fires, and answers then.
function simOperation(label, pathString, run, succeed, fail, makeError) {
  return _GengSim.at(
    0,
    function () {
      var result;
      try {
        result = run();
      } catch (e) {
        if (e instanceof SimError) {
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

function simKind(node) {
  return node.kind === "dir" ? 1 : 0;
}

function readFile(makeError, pathString, succeed, fail) {
  return simOperation("readFile", pathString, function () {
    var found = simExisting(pathString, "open");
    if (found.node.kind === "dir") simFail("EISDIR", "read", null);
    return new Uint8Array(found.node.bytes);
  }, succeed, fail, makeError);
}

function simWrite(label, pathString, data, append, succeed, fail, makeError) {
  return simOperation(label, pathString, function () {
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
  }, succeed, fail, makeError);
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
    var found = simExisting(pathString, "lstat");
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
    var found = simExisting(pathString, "unlink");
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

function listDirectory(build, makeError, pathString, succeed, fail) {
  return simOperation("listDirectory", pathString, function () {
    var node = simExisting(pathString, "scandir").node;
    if (node.kind !== "dir") simFail("ENOTDIR", "scandir", pathString);
    var names = Array.from(node.entries.keys()).sort();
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
    var from = simLookup(oldPath, "rename");
    if (from.node === null) fail2("ENOENT");
    var to = simLookup(newPath, "rename");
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
  var size = node.kind === "dir" ? 4096 : node.bytes.length;
  return makeMetadata(simKind(node), 1, 1000, 1000, size, 4096, Math.ceil(size / 512), Math.floor(node.atime), Math.floor(node.mtime), Math.floor(node.ctime), Math.floor(node.birth));
}

function stat(makeMetadata, makeError, pathString, succeed, fail) {
  return simOperation("metadata", pathString, function () {
    return simMetadata(makeMetadata, simExisting(pathString, "stat").node);
  }, succeed, fail, makeError);
}

function lstat(makeMetadata, makeError, pathString, succeed, fail) {
  return simOperation("metadata", pathString, function () {
    return simMetadata(makeMetadata, simExisting(pathString, "lstat").node);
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
