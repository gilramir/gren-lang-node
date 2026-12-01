// WebSocketServer's externs (m1b-extern.md §H8 step 5; the connection and
// close listeners, m1b-source.md §SO15).
//
// A connection is an object with `id`, `client` and `readable`, under plain
// keys, which --optimize does not rename, and it crosses as a handle (D199).

var _WebSocketServer_nextConnectionId = 0;

// Every connection's message stream is set up when it arrives, so the server
// is given the two constructors of `Message` when it is created, and a
// listener added later only adds itself to the server's set of them.
//
// Its limits (Dnene83, the security review's L7): a browser's connection is
// taken only from the server's own origin, one whose Origin names the host it
// asked for, or one the options allow (`allowedOrigins`), so that a page on
// another site cannot use a visitor's cookies on it; one without an Origin,
// which is no browser's, is taken. A message past `maxMessageBytes` is closed
// by `ws` with 1009. More than `maxBufferedBytes` waiting, sent and not yet
// written or received and not yet read, closes the connection with 1008.
function createServer(
  makeError,
  textMessage,
  binaryMessage,
  host,
  port,
  allowedOrigins,
  maxMessageBytes,
  maxBufferedBytes,
  succeed,
  fail,
) {
  var WebSocket = require("ws");
  var server = new WebSocket.Server({
    host: host,
    port: port,
    maxPayload: maxMessageBytes,
    verifyClient: function (info, done) {
      done(originAllowed(info.origin, info.req.headers.host, allowedOrigins), 403, "Forbidden");
    },
  });
  server.__grenMaxBuffered = maxBufferedBytes;
  var connectionListeners = new Set();
  var closeListeners = new Set();
  server.__grenConnectionListeners = connectionListeners;
  server.__grenCloseListeners = closeListeners;

  server.on("connection", function (client, request) {
    // A ReadableStream that surfaces this connection's incoming messages,
    // read through the Stream module from WebSocketServer.Connection.readable.
    // Its queue counts bytes: the size of the message being enqueued is put
    // where the strategy reads it, so desiredSize falls below zero when more
    // than maxBufferedBytes wait unread.
    var streamClosed = false;
    var controller;
    var nextSize = 0;
    var readable = new ReadableStream(
      {
        start: function (c) {
          controller = c;
        },
      },
      {
        highWaterMark: maxBufferedBytes,
        size: function () {
          return nextSize;
        },
      },
    );

    var connection = {
      id: _WebSocketServer_nextConnectionId++,
      client: client,
      readable: readable,
      headers: headerPairs(request.headers),
      maxBuffered: maxBufferedBytes,
    };

    connectionListeners.forEach(function (l) {
      l.events.emit(l.build(connection));
    });

    client.on("message", function (data, isBinary) {
      if (streamClosed) return;
      nextSize = data.byteLength;
      controller.enqueue(
        isBinary
          ? binaryMessage(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
          : textMessage(data.toString()),
      );
      if (controller.desiredSize < 0) {
        client.close(1008, "too much unread");
      }
    });

    client.on("close", function (code, reason) {
      // Close the message stream so readers observe end-of-stream.
      if (!streamClosed) {
        streamClosed = true;
        try {
          controller.close();
        } catch (e) {
          // Controller may already be closed or errored; safe to ignore.
        }
      }
      closeListeners.forEach(function (l) {
        l.events.emit(l.build(connection, code, reason.toString()));
      });
    });

    client.on("error", function (err) {
      // Error the message stream so active readers stop. There is no separate
      // error listener: callers observe this as Stream.Cancelled <message>.
      if (!streamClosed) {
        streamClosed = true;
        try {
          controller.error(err.message);
        } catch (e) {
          // Controller may already be closed or errored; safe to ignore.
        }
      }
    });
  });

  server.on("error", function (e) {
    fail(makeError(e.code || "UNKNOWN", e.message));
  });

  server.on("listening", function () {
    succeed(server);
  });
}

// Whether a connection's Origin may connect: none (not a browser), one
// naming the host the request asked for, or one listed.
function originAllowed(origin, host, allowed) {
  if (origin === undefined) return true;
  if (allowed.indexOf(origin) >= 0) return true;
  try {
    return new URL(origin).host === String(host).toLowerCase();
  } catch (e) {
    return false;
  }
}

// The upgrade request's headers as alternating names and values, as
// HttpServer reads a request's: names in lowercase, a repeated one as node
// takes it.
function headerPairs(headers) {
  var pairs = [];
  Object.keys(headers).forEach(function (name) {
    var value = headers[name];
    pairs.push(name, Array.isArray(value) ? value.join(", ") : String(value));
  });
  return pairs;
}

// LISTENING

// A listener is its entry in one of the server's two sets (D71): the caller's
// source and the Geng function that builds the `msg`. Removing it deletes the
// entry, so removing it twice does nothing.
function addListener(set, events, build, succeed) {
  var entry = { events: events, build: build };
  set.add(entry);
  succeed({ set: set, entry: entry });
}

function onConnection(server, events, build, succeed, fail) {
  addListener(server.__grenConnectionListeners, events, build, succeed);
}

function onClose(server, events, build, succeed, fail) {
  addListener(server.__grenCloseListeners, events, build, succeed);
}

function removeListener(handle, succeed, fail) {
  handle.set.delete(handle.entry);
  succeed();
}

// CONNECTIONS

function getConnectionId(connection) {
  return connection.id;
}

function getReadable(connection) {
  return connection.readable;
}

function getHeaders(connection) {
  return connection.headers;
}

// A send that would leave more than the connection's limit waiting to be
// written, to a client that does not read, closes it with 1008 and fails.
function sendData(makeError, connection, data, succeed, fail) {
  var size = typeof data === "string" ? Buffer.byteLength(data) : data.byteLength;
  if (connection.client.bufferedAmount + size > connection.maxBuffered) {
    connection.client.close(1008, "too much unsent");
    fail(makeError("EMSGSIZE", "more than the connection's limit waits to be sent"));
    return;
  }
  try {
    connection.client.send(data, function (err) {
      if (err) {
        fail(makeError(err.code || "", err.message || ""));
      } else {
        succeed();
      }
    });
  } catch (e) {
    fail(makeError(e.code || "", e.message || ""));
  }
}

function send(makeError, connection, text, succeed, fail) {
  sendData(makeError, connection, text, succeed, fail);
}

function sendBytes(makeError, connection, bytes, succeed, fail) {
  sendData(
    makeError,
    connection,
    Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    succeed,
    fail,
  );
}

function close(makeError, connection, code, reason, succeed, fail) {
  try {
    connection.client.close(code, reason);
    succeed();
  } catch (e) {
    fail(makeError(e.code || "", e.message || ""));
  }
}
