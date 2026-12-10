// Terminal's externs in a simulation build (geng-lang m4-simulation.md §SM19).
// A simulated program has no terminal: its output goes to the runner, as a
// program's piped to a file does, so it is not a TTY, has no colors and no
// size, and is never resized.

function init(build, succeed, fail) {
  return _GengSim.at(0, function () { succeed(build(false, 0, 0, 0)); }, "Terminal.init");
}

function setStdInRawMode(toggle, succeed, fail) {
  return _GengSim.at(0, function () { succeed({}); }, "Terminal.setStdInRawMode " + toggle);
}

function setProcessTitle(title, succeed, fail) {
  return _GengSim.at(0, function () { succeed({}); }, "Terminal.setProcessTitle");
}

function onResize(events, build, succeed, fail) {
  return _GengSim.at(0, function () { succeed({}); }, "Terminal.onResize");
}

function removeListener(listener, succeed, fail) {
  return _GengSim.at(0, function () { succeed({}); }, "Terminal.removeListener");
}
