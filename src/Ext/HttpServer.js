// HttpServer's and HttpServer.Response's externs (m1b-extern.md §H8 step 5;
// listening and responding, m1b-source.md §SO15).

var http = require("node:http");
var stream = require("node:stream");

// The server is a handle (D199). HttpServer.gren takes it out of its `Server`
// before a listener is added to it.
function createServer(makeError, host, port, succeed, fail) {
  const server = http.createServer();
  server.on("error", function (e) {
    fail(makeError(e.code, e.message));
  });
  server.listen(port, host, function () {
    succeed(server);
  });
}

// LISTENING

// Each request is read to its end and emitted into the caller's source (D71),
// built by the Geng function it is handed: the URL, the raw headers as
// alternating names and values, the method, the body and node's response.
// The listener itself is the handle, so removing it removes exactly it.
function onRequest(server, requests, build, succeed, fail) {
  var listener = function (request, response) {
    // May want to support non-http protocols, proxies, and X-Forwarded-For header(s).
    // Note: the `request` here is a node `http.IncomingMessage`, not a `http.ClientRequest`,
    // so we can't just look at `request.protocol`, etc.
    // A request whose Host or target is not a URL is answered 400 here and
    // goes no further: `new URL` throws for it (`Host: [`), and a throw in
    // this listener ended the whole server's process (a security review's
    // L1, geng-lang docs/security-review-2026-11-30.md).
    var url;
    try {
      url = new URL(request.url, `http://${request.headers.host}`);
    } catch (e) {
      response.statusCode = 400;
      response.setHeader("connection", "close");
      response.end();
      return;
    }
    var body = [];
    request
      .on("data", function (chunk) {
        body.push(chunk);
      })
      // TODO: Timeouts.
      // Currently, if the request never ends (because of an error, or...?)
      // the server will hang until manually killed.
      .on("end", function () {
        var buffer = Buffer.concat(body);
        requests.emit(
          build(
            url.href,
            request.rawHeaders,
            request.method,
            new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength),
            response,
          ),
        );
      });
  };
  server.on("request", listener);
  succeed({ server: server, listener: listener });
}

function removeListener(handle, succeed, fail) {
  handle.server.off("request", handle.listener);
  succeed();
}

// RESPONDING

// The task completes once the response is finished or can no longer be, so a
// client that went away does not leave it outstanding. Each header's values are
// an array, which setHeader writes as a line per value; Response lowercases the
// names, since setHeader matches them without case and a second spelling of
// one would replace the first.
//
// A header node refuses, a value with a CR or an LF or a character past
// U+00FF, made setHeader throw, which ended the process, and `send` cannot
// fail; such a response goes out as a 500 with no headers and no body (a
// security review's L4).
function respond(response, status, keys, values, body, succeed) {
  response.statusCode = status;
  try {
    for (var i = 0; i < keys.length; i++) {
      response.setHeader(keys[i], values[i]);
    }
  } catch (e) {
    response.getHeaderNames().forEach(function (name) {
      response.removeHeader(name);
    });
    response.statusCode = 500;
    body = "";
  }
  stream.finished(response, function () {
    succeed();
  });
  response.end(body);
}

function sendString(response, status, keys, values, body, succeed, fail) {
  respond(response, status, keys, values, body, succeed);
}

function sendBytes(response, status, keys, values, body, succeed, fail) {
  respond(response, status, keys, values, body, succeed);
}
