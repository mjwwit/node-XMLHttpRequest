# Migrating from 4.x to 5.0

Version 5 is a TypeScript rewrite. Where version 4 had its own behavior, version 5 follows the [XMLHttpRequest Standard](https://xhr.spec.whatwg.org/) and browsers. Most code written for browser XHR works unchanged; code that relied on version 4's quirks may not.

## Requirements and imports

- Node.js 24.22.3 or later on Node.js 24, or 26.13.1 or later, is required (was 13).
- The `xmlhttprequest-ssl/lib/XMLHttpRequest` deep import is gone, and internal paths are no longer importable. Import the package itself:

  ```js
  const XMLHttpRequest = require('xmlhttprequest-ssl')
  // or
  import { XMLHttpRequest } from 'xmlhttprequest-ssl'
  ```

- The package now ships ESM and TypeScript declarations.

## Changed defaults

- **`file:` URLs are off.** `allowFileSystemResources` now defaults to `false` (was `true`). Set it to `true` to read local files; only GET requests and regular files are allowed.
- **Responses are decompressed.** Requests send `Accept-Encoding`, and gzip, deflate, Brotli and Zstandard responses are decoded, like `fetch`. To get the raw bytes, set `disableHeaderCheck: true` and an `Accept-Encoding: identity` request header.
- **Connections are reused.** Requests without an `agent` option use Node's global HTTP(S) agent, which keeps connections alive. Version 4 used `agent: false`, a new connection per request. Pass `agent: false` to keep that behavior. If the server drops a reused connection, `GET`, `HEAD`, `OPTIONS`, `PUT` and `DELETE` requests are sent again; other methods fail with a network error.
- **Invalid options throw.** The constructor throws a `TypeError` for an invalid boolean, `followRedirects`, `maxRedirects`, `maxResponseSize` or `syncPolicy` value, so a mistake can't turn a protection off. `maxRedirects` must be a non-negative integer: version 4 accepted `Infinity`, turned negative numbers into 0 and used 20 for anything that is not a number.
- **Synchronous warning.** With `syncPolicy: "warn"`, the warning is a `DeprecationWarning` with code `XHR_SYNC`, emitted through `process.emitWarning` once per process, instead of a message on every synchronous `open()`.

## Errors

- Network errors leave `status` at `0` and `statusText` empty. Version 4 put the error message in `statusText`; subscribe to the `xmlhttprequest-ssl:error` [diagnostics channel](README.md#failure-reasons) to get the error.
- `responseXML` is `null` after an error (was `""`).
- Synchronous requests throw `DOMException`s (`NetworkError`, `TimeoutError`, `InvalidStateError` and so on), with the underlying error as `cause`, and fire no `error`, `timeout` or `loadend` events.
- With `syncPolicy: "disabled"`, synchronous `send()` throws a `NetworkError` `DOMException` (was a plain `Error`).
- Invalid arguments throw the standard exceptions, such as `SyntaxError` for an invalid method or header and `InvalidStateError` for calls in the wrong state.

## Events

- Listeners receive real `Event` and `ProgressEvent` objects (was a plain `{ type }` object), with `target`, `loaded`, `total` and `lengthComputable` where the standard defines them.
- `dispatchEvent()` takes an `Event`, not an event name.
- Events are dispatched synchronously when the standard fires them. Version 4 deferred listeners at `DONE` with `setTimeout`.
- Adding the same listener twice registers it once, like any `EventTarget`.
- Upload events only fire if `upload` listeners are registered before `send()`.
- Listeners may call `open()` or `abort()`; results of the old request never overwrite the new one.

## Requests

- `setRequestHeader()` silently ignores forbidden headers and returns `undefined`. Version 4 logged a warning and returned `false`.
- `Content-Length` and `Transfer-Encoding` are ignored, even with `disableHeaderCheck`.
- Header names and values are validated. CR, LF and NUL always throw a `SyntaxError`, even with `disableHeaderCheck`.
- Cross-origin redirects drop `Authorization`, `Proxy-Authorization`, `Cookie`, URL credentials and client certificates. With an HTTPS agent, custom or global, that carries a client certificate or a `secureContext`, they fail instead.
- A custom `agent` instance with a synchronous request throws instead of being silently ignored.

## Responses

- `responseText` throws `InvalidStateError` unless `responseType` is `""` or `"text"`.
- Setting an unsupported `responseType` is ignored, as in browsers. Version 4 stored any value.
- `open()` keeps `responseType`. Reset it yourself when reusing an instance.
- `getAllResponseHeaders()` returns lowercase names, sorted, with each line ending in CRLF. `Set-Cookie` headers are hidden.
- Without a known charset, XML decodes with the encoding it declares, and HTML `"document"` responses with the one in their `<meta>` tag. Everything else decodes as UTF-8. `data:` URLs follow the standard parser, so `;base64` must be the last parameter.
- `responseXML` throws `InvalidStateError` unless `responseType` is `""` or `"document"`. With `""`, only XML MIME types are parsed; HTML is only parsed for `"document"`.
- Hooks (`xmlParser`, `textDecoder`) receive a copy of the options as `this`, not the object you passed. Use closures instead of `this`.

## Synchronous requests

- Synchronous requests run in a worker thread instead of a spawned `node` process. They are faster, write no temporary files and support `timeout` and all response types.
- They still block the calling event loop, so a server on that same event loop can't answer them.

## New options

- `followRedirects`: `"all"` (default), `"no-downgrade"` or `"none"`.
- `maxResponseSize`: limit the decoded response size.
- `documentSerializer`: required for `send(document)`.

The `passphrase` option was documented as `passhphrase` in the version 4 README; the option has always been `passphrase`.
