// HttpClient.send as an extern (m1b-extern.md §H8 step 5). The deprecated
// streaming API, `stream`, `sendChunk`, `startReceive` and `abort`, was its
// effect manager's and is deleted (m1b-source.md §SO16).
//
// One implementation serves four declarations in HttpClient.gren, one per
// shape of response body: text (for a string or JSON), bytes, a stream, and
// none. A response crosses as its status, status text, header names and header
// values, and the body, all handed to the Geng function that builds it. A
// failure crosses as a kind and a detail, except a bad status, which carries a
// whole response with its body as bytes.

function toBytes(arrayBuffer) {
  return new Uint8Array(arrayBuffer);
}

// fetch combines repeated headers with ", ", except set-cookie, which `entries`
// gives once per cookie; each name's values are collected into one array. The
// kernel put fetch's string where the type says `Array String`
// (m1b-extern.md §H16.5).
function headersOf(res) {
  var names = [];
  var values = [];
  var index = {};
  for (const [key, value] of res.headers.entries()) {
    var name = key.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(index, name)) {
      values[index[name]].push(value);
    } else {
      index[name] = names.length;
      names.push(name);
      values.push([value]);
    }
  }
  return { names: names, values: values };
}

function respond(makeResponse, res, body) {
  var headers = headersOf(res);
  return makeResponse(
    res.status,
    res.statusText,
    headers.names,
    headers.values,
    body,
  );
}

function request(
  expectType,
  makeResponse,
  makeBadStatus,
  makeError,
  method,
  url,
  headerNames,
  headerValues,
  bodyType,
  bodyText,
  bodyBytes,
  bodyStream,
  timeoutMs,
  succeed,
  fail,
) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort("ERR_TIMEOUT"), timeoutMs);

  // This makes sure a left over setTimeout doesn't keep node running.
  function succeedWith(value) {
    clearTimeout(timeout);
    succeed(value);
  }

  function failWith(value) {
    clearTimeout(timeout);
    fail(value);
  }

  var headers = {};
  for (var i = 0; i < headerNames.length; i++) {
    headers[headerNames[i]] = headerValues[i];
  }

  var body =
    bodyType === "STRING"
      ? bodyText
      : bodyType === "BYTES"
        ? bodyBytes
        : bodyType === "STREAM"
          ? bodyStream
          : null;

  fetch(url, {
    method: method,
    headers: headers,
    duplex: "half",
    body: body,
    signal: controller.signal,
  })
    .then((res) => {
      if (!res.ok) {
        return res.arrayBuffer().then((b) => {
          var headers = headersOf(res);
          return () => failWith(
            makeBadStatus(
              res.status,
              res.statusText,
              headers.names,
              headers.values,
              toBytes(b),
            ),
          );
        });
      }

      switch (expectType) {
        case "NOTHING":
          return res.blob().then((b) => {
            if (b.size === 0) {
              return () => succeedWith(respond(makeResponse, res, {}));
            } else {
              return () => failWith(
                makeError(
                  "UNEXPECTED_BODY",
                  "Received response body where I expected none.",
                ),
              );
            }
          });

        case "ANYTHING":
          return () => succeedWith(respond(makeResponse, res, {}));

        case "STRING":
          return res.text().then((t) => {
            return () => succeedWith(respond(makeResponse, res, t));
          });

        // The text is parsed here, so that a body that is not JSON fails as it
        // did when this was `res.json()`; Geng decodes the text.
        case "JSON":
          return res.text().then((t) => {
            JSON.parse(t);
            return () => succeedWith(respond(makeResponse, res, t));
          });

        case "BYTES":
          return res.arrayBuffer().then((b) => {
            return () => succeedWith(respond(makeResponse, res, toBytes(b)));
          });

        case "STREAM":
          return () => succeedWith(respond(makeResponse, res, res.body));
      }
    })
    .catch((e) => {
      if (controller.signal.reason === "ERR_TIMEOUT") {
        return () => failWith(makeError("TIMEOUT", ""));
      } else if (e.code === "ERR_INVALID_HTTP_TOKEN") {
        return () => failWith(makeError("BAD_HEADERS", ""));
      } else if (e.code === "ERR_INVALID_URL" || (e.cause && e.cause.code === "ERR_INVALID_URL")) {
        // fetch throws a TypeError whose cause holds the code, so this was
        // never reached and a bad URL was an UnknownError (RL20, row 16).
        return () => failWith(makeError("BAD_URL", url));
      } else if (e && e.name === "TypeError" && e.message === "fetch failed") {
        // undici's word for a request that got no answer; its cause says why
        // (geng-lang browser.md §BR18, Dnene143).
        return () => failWith(
          makeError("NETWORK", method + " " + url + ": fetch failed" + causeOf(e)),
        );
      } else {
        return () => failWith(
          makeError("UNKNOWN", "problem with request: " + e.message + causeOf(e)),
        );
      }
    })
    // Each step above answers how to settle rather than settling, and this
    // settles outside the chain's .catch: settling runs the Geng continuation,
    // and a crash there was caught as a failed request and answered a second
    // time, so the program ended on "completed more than once" in place of
    // its own crash (gren-lang/core 047b54a fixed Crypto and Stream this way).
    .then((settle) => settle());

  return () => {
    controller.abort();
  };
}

// What fetch's "fetch failed" leaves out: its `cause`, the network's own
// error, with its code (`ECONNREFUSED`, `ENOTFOUND`, ...), and each error of
// an AggregateError, which node gives when every address of a host failed.
// Without it every network failure read the same (node#86; geng-lang
// releasing.md RL20, row 16).
function causeOf(e) {
  var cause = e && e.cause;
  if (!cause) return "";
  var parts = (cause.errors && cause.errors.length ? cause.errors : [cause])
    .map(function (c) {
      var message = String((c && c.message) || c);
      return c && c.code && message.indexOf(c.code) === -1 ? c.code + ": " + message : message;
    });
  return " (" + parts.join("; ") + ")";
}

function believe(x) {
  return x;
}

// A request under `initializeForHost base` (Dnene129; node#85): a URL that is
// not a full one is appended to the base, as it always was, and a full one is
// taken as written. Either way the result is parsed, and it must have the
// base's scheme, host and port, and a path at or under the base's, compared
// after `..` and `.` are resolved. Otherwise the answer is `refuse` with why,
// and no request is made. The check was the string append alone, so `:8080/`,
// `.evil.net/` or `@evil.net/` reached another port or host, and a full URL
// was appended to the base.
function resolveForHost(accept, refuse, base, url) {
  var baseUrl;
  try {
    baseUrl = new URL(base);
  } catch (e) {
    return refuse("the permission's base " + JSON.stringify(base) + " is not a URL");
  }
  var full = URL.canParse(url) ? url : base + url;
  var target;
  try {
    target = new URL(full);
  } catch (e) {
    return refuse(JSON.stringify(full) + " is not a URL");
  }
  if (target.protocol !== baseUrl.protocol || target.host !== baseUrl.host) {
    return refuse(
      target.href + " is not on " + baseUrl.protocol + "//" + baseUrl.host +
        ", the only host this permission reaches",
    );
  }
  var basePath = baseUrl.pathname;
  var under =
    target.pathname === basePath ||
    target.pathname.startsWith(basePath.endsWith("/") ? basePath : basePath + "/");
  if (!under) {
    return refuse(target.href + " is not under " + baseUrl.href + ", the only path this permission reaches");
  }
  return accept(target.href);
}
