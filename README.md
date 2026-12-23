# xmlhttprequest-ssl

[![npm](https://img.shields.io/npm/v/xmlhttprequest-ssl)](https://www.npmjs.com/package/xmlhttprequest-ssl)
[![Test](https://github.com/mjwwit/node-XMLHttpRequest/actions/workflows/test.yml/badge.svg?branch=master)](https://github.com/mjwwit/node-XMLHttpRequest/actions/workflows/test.yml)
[![Node](https://img.shields.io/node/v/xmlhttprequest-ssl)](package.json)
[![License](https://img.shields.io/npm/l/xmlhttprequest-ssl)](LICENSE)

A dependency-free [XMLHttpRequest](https://xhr.spec.whatwg.org/) for Node.js, written in strict TypeScript. It supports HTTP, HTTPS, `data:` and (opt-in) `file:` URLs, asynchronous and synchronous requests, and both CommonJS and ESM from one implementation.

Use it to run code written against the browser XHR API in Node. For new code, prefer Node's built-in [`fetch`](https://nodejs.org/api/globals.html#fetch).

## Install

```sh
npm install xmlhttprequest-ssl
```

Requires Node.js 24.22.3 or later on Node.js 24, or 26.13.1 or later. Earlier versions can reuse an HTTPS connection opened with other TLS options (CVE-2026-123877).

## Usage

```ts
import { XMLHttpRequest } from 'xmlhttprequest-ssl'

const xhr = new XMLHttpRequest()
xhr.open('GET', 'https://example.com')
xhr.onload = () => console.log(xhr.status, xhr.responseText)
xhr.onerror = () => console.error('Network error')
xhr.send()
```

With `async`/`await`:

```ts
import { XMLHttpRequest } from 'xmlhttprequest-ssl'

const get = (url: string): Promise<XMLHttpRequest> =>
	new Promise((resolve, reject) => {
		const xhr = new XMLHttpRequest()
		xhr.open('GET', url)
		xhr.onload = () => resolve(xhr)
		xhr.onerror = () => reject(new Error(`Request to ${url} failed`))
		xhr.ontimeout = () => reject(new Error(`Request to ${url} timed out`))
		xhr.timeout = 10_000
		xhr.send()
	})

const { status, responseText } = await get('https://example.com')
```

The default export, the named `XMLHttpRequest` export and both CommonJS forms are the same constructor:

```js
const XMLHttpRequest = require('xmlhttprequest-ssl')
const { XMLHttpRequest: Same } = require('xmlhttprequest-ssl')
```

### TypeScript

Types are included. They are built on TypeScript's DOM declarations, so the instance is assignable to the global `XMLHttpRequest` type. Install `@types/node` for your Node.js version (an optional peer dependency, needed for TypeScript only), and add the DOM libraries and Node's types to your `tsconfig.json`:

```json
{
	"compilerOptions": {
		"lib": ["ES2023", "DOM", "DOM.Iterable"],
		"types": ["node"]
	}
}
```

The constructor options type is exported as `Options` in ESM and as `XMLHttpRequest.Options` in CommonJS.

## API

The instance follows the [XMLHttpRequest Standard](https://xhr.spec.whatwg.org/):

- State: [`readyState`](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/readyState) and the `UNSENT`, `OPENED`, `HEADERS_RECEIVED`, `LOADING` and `DONE` constants.
- Request: [`open()`](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/open), [`setRequestHeader()`](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/setRequestHeader), [`timeout`](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/timeout), [`withCredentials`](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/withCredentials), [`upload`](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/upload), [`send()`](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/send) and [`abort()`](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/abort).
- Response: [`responseURL`](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/responseURL), [`status`](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/status), [`statusText`](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/statusText), [`getResponseHeader()`](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/getResponseHeader), [`getAllResponseHeaders()`](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/getAllResponseHeaders), [`overrideMimeType()`](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/overrideMimeType), [`responseType`](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/responseType), [`response`](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/response), [`responseText`](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/responseText) and [`responseXML`](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/responseXML).
- Response types: `""`, `"text"`, `"json"`, `"arraybuffer"`, `"blob"` and `"document"`.
- Events: `readystatechange`, `loadstart`, `progress`, `abort`, `error`, `timeout`, `load` and `loadend`, through `addEventListener()` or `on…` handler properties. Upload events fire on `upload` when its listeners are registered before `send()`. Events are real `Event` and [`ProgressEvent`](https://developer.mozilla.org/docs/Web/API/ProgressEvent) objects.
- Request bodies: strings, `URLSearchParams`, `ArrayBuffer`, typed arrays and `DataView` (including `Buffer`), `Blob`, `FormData` and, with the `documentSerializer` option, `Document`. GET and HEAD ignore the body.
- Node extension: `getRequestHeader(name)` returns a request header. It is deprecated.

### HTTP behavior

- Requests send `Accept: */*` and `User-Agent: node-XMLHttpRequest` unless you set them. Body types get the standard default `Content-Type`, such as `text/plain;charset=UTF-8` for strings.
- Like `fetch`, requests send `Accept-Encoding: gzip, deflate` (plus `br, zstd` over HTTPS), and gzip, deflate, Brotli and Zstandard responses are decoded. As in browsers, empty, truncated and raw-deflate bodies decode. Like Node's `fetch`, a response with more than five chained codings is a network error.
- Redirects follow the Fetch method and body rules: 303, and 301/302 after POST, become GET. Cross-origin redirects drop `Authorization`, `Proxy-Authorization`, `Cookie`, URL credentials and client certificates; an HTTPS agent, custom or global, that carries a client certificate or a `secureContext` makes them fail instead. Redirects only go to `http:` and `https:` URLs.
- Response text is decoded with the byte order mark's encoding, else the `charset` from `overrideMimeType()` or `Content-Type`, else the encoding an XML document declares (or, for `"document"` responses, an HTML `<meta>` tag), else UTF-8.
- `Set-Cookie` response headers are hidden, as in browsers.
- This is a server-side client: CORS is not enforced, there is no cookie jar, and `withCredentials` is validated and stored but has no effect.
- Requests use Node's global HTTP(S) agent by default, which keeps connections alive.

### Failure reasons

As in browsers, the `error` event doesn't say what went wrong. For logging and debugging, subscribe to the `xmlhttprequest-ssl:error` [diagnostics channel](https://nodejs.org/api/diagnostics_channel.html), which gets a message just before the `error` event of an asynchronous request:

```ts
import { subscribe } from 'node:diagnostics_channel'

subscribe('xmlhttprequest-ssl:error', (message) => {
	const { method, url, error } = message as { method: string; url: string; error: unknown }
	console.error(`${method} ${url} failed`, error)
})
```

The message also holds the `XMLHttpRequest` instance as `xhr`. `url` is the URL passed to `open()`, without credentials but with its query string. Timeouts and aborts have their own events and are not published. Synchronous requests throw instead, with the reason as `cause`.

## Synchronous requests

```ts
const xhr = new XMLHttpRequest({ syncPolicy: 'enabled' })
xhr.open('GET', 'https://example.com', false)
xhr.timeout = 5000
xhr.send()
console.log(xhr.responseText)
```

A worker thread runs the request with the same transport as asynchronous requests, and the calling thread sleeps with `Atomics.wait` until it answers. No temporary files, child processes or busy loops are involved.

- **Blocking:** a synchronous request blocks the calling event loop, so a server on that same event loop can never answer it. Run local test servers in another process or worker.
- **Policy:** `syncPolicy: "warn"` (the default) allows synchronous requests and emits one `DeprecationWarning` (code `XHR_SYNC`) per process. `"enabled"` allows them silently. `"disabled"` makes synchronous `send()` throw a `NetworkError`.
- **Errors:** failures throw a `NetworkError` or `TimeoutError` `DOMException` and fire no `error`, `timeout` or `loadend` events. The underlying error, such as one with code `ECONNREFUSED`, is its `cause`.
- **Timeouts:** `timeout = 0` sets no deadline. Separately, the request fails with a `NetworkError` if the worker does not start within 5 seconds or stops responding for 5 seconds, and at once if the worker exits. Time during which the whole process is paused doesn't count towards these 5 seconds.
- **Worker rules:** Node applies the XHR rules for workers on every thread, so synchronous requests support `timeout` and all response types.
- **Limits:** a custom `agent` instance cannot cross the worker boundary, so synchronous requests with one throw. Parser, decoder and serializer hooks run on the calling thread.
- **Worker state:** the worker has its own module instances. Command-line flags (such as `--use-env-proxy`) and environment variables (such as `NODE_EXTRA_CA_CERTS`) apply to it, but changes made at runtime on the calling thread do not, such as replacing `http.globalAgent`, calling `tls.setDefaultCACertificates()` or patching Node modules.
- **Bundling:** the worker loads `sync-worker.js` from the directory of `sync.js`. Bundlers must keep both files from the package's `dist` directory side by side, or synchronous requests fail with a `NetworkError`.

## Options

Pass Node-specific options to the constructor: `new XMLHttpRequest(options)`. An invalid value for a boolean, `followRedirects`, `maxRedirects`, `maxResponseSize` or `syncPolicy` option throws a `TypeError`.

| Option                                              | Default       | Behavior                                                                                                         |
| --------------------------------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------- |
| `pfx`, `key`, `passphrase`, `cert`, `ca`, `ciphers` | unset         | Node [TLS options](https://nodejs.org/api/https.html#httpsrequestoptions-callback)                               |
| `rejectUnauthorized`                                | `true`        | Verify TLS certificates                                                                                          |
| `agent`                                             | global agent  | Node HTTP(S) `Agent`; custom instances work for asynchronous requests only                                       |
| `autoUnref`                                         | `false`       | Unref request sockets and timers so they don't keep the process alive                                            |
| `allowFileSystemResources`                          | `false`       | Allow GET requests to read regular files through `file:` URLs                                                    |
| `followRedirects`                                   | `"all"`       | `"all"`, `"no-downgrade"` (refuse HTTPS to HTTP redirects) or `"none"` (return the 3xx response)                 |
| `maxRedirects`                                      | `20`          | Maximum number of redirects to follow                                                                            |
| `maxResponseSize`                                   | `Infinity`    | Maximum decoded response size in bytes; larger responses fail with a network error                               |
| `origin`                                            | unset         | Base URL for relative request URLs                                                                               |
| `syncPolicy`                                        | `"warn"`      | `"warn"`, `"enabled"` or `"disabled"`; see [Synchronous requests](#synchronous-requests)                         |
| `disableHeaderCheck`                                | `false`       | Allow headers that browsers forbid, such as `Host` and `Cookie`, but not `Content-Length` or `Transfer-Encoding` |
| `xmlParser`                                         | unset         | `(text: string) => Document \| null`; parses XML and HTML responses                                              |
| `documentSerializer`                                | unset         | `(document: Document) => string`; required for `send(document)`                                                  |
| `textDecoder`                                       | `TextDecoder` | `(buffer: Buffer, encoding: string) => string`; decodes response text                                            |

Node has no DOM, so `responseXML` and `"document"` responses are `null` without `xmlParser`, and sending a `Document` without `documentSerializer` throws a `TypeError`. HTML is only parsed for `responseType = "document"`.

## Security

Read this before passing URLs you don't control to this library.

- **No SSRF protection.** Any `http:` or `https:` host is allowed, including `localhost`, private networks and cloud metadata addresses, and redirects can lead there. Validate URLs yourself. Use `followRedirects: "none"` to check each redirect target before following it.
- **Resource limits.** Responses are unlimited by default. Set `maxResponseSize` and `timeout` for untrusted servers: a response that fills Node's heap ends the process, which no error handling can prevent.
- **Local files.** `file:` URLs are off by default. `allowFileSystemResources: true` lets any `file:` URL read any regular file the process can read; only enable it for trusted URLs.
- **TLS.** Certificates are verified by default. `rejectUnauthorized: false` disables verification and exposes requests to interception.
- **Headers.** `disableHeaderCheck: true` lets callers set headers that browsers forbid, such as `Host` and `Cookie`. `Content-Length` and `Transfer-Encoding` are always ignored, because a wrong value would corrupt other requests on the same connection. CR, LF and NUL are always rejected, so header injection is not possible either way.
- **Credentials.** Credentials and client certificates are dropped on cross-origin redirects. An HTTPS agent, custom or global, with a client certificate or a `secureContext` refuses cross-origin redirects, because Node would send the certificate to the new origin. Certificates that an agent adds in its own code can't be detected. HTTPS to HTTP redirects are followed by default, like Node's other HTTP clients; use `followRedirects: "no-downgrade"` to refuse them.

Report vulnerabilities as described in [SECURITY.md](SECURITY.md).

## Differences from the standard

Deviations from the XMLHttpRequest Standard:

- Progress events fire for every received or sent chunk, not every 50 ms. Upload progress counts the bytes handed to Node's HTTP client, not those the server has received.
- Calling `abort()` or `open()` in a `readystatechange` listener at `DONE` after a successful response suppresses `load` and `loadend`, like Chromium. The standard still fires them.
- `data:` and `file:` requests with a body fire no upload events, like Chromium. The standard fires `upload.loadstart` only.
- Progress for a compressed response reports `total` 0 and `lengthComputable` false, like Chromium. The standard reports the compressed `Content-Length`, which the decoded `loaded` can exceed.
- Header values with control characters other than tab throw a `SyntaxError`, because Node's HTTP client rejects them. The standard only forbids NUL, CR and LF.
- Responses with a control character other than tab in a header value, or with duplicate `Content-Length` headers, are network errors, because Node's HTTP parser rejects them.

Node-specific behavior:

- `file:` URLs are off by default; see [Options](#options).
- A custom `agent` serves one scheme, so a redirect between HTTP and HTTPS fails rather than bypassing it.
- A request that fails because the server dropped a reused connection is sent again, but only for `GET`, `HEAD`, `OPTIONS`, `PUT` and `DELETE`. Other methods, such as `POST`, fail with a network error, because the server may have handled them already and [HTTP advises against repeating them](https://www.rfc-editor.org/rfc/rfc9110.html#section-9.2.2). Chromium and Firefox do repeat them. Pass `agent: false` to use a new connection for every request.
- Synchronous requests run in a worker thread and support `timeout`; see [Synchronous requests](#synchronous-requests).

## Upgrading from 4.x

Version 5 is a TypeScript rewrite that follows the standard more closely. See [MIGRATION.md](MIGRATION.md) for the breaking changes and [CHANGELOG.md](CHANGELOG.md) for what's new.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). This project follows a [Code of Conduct](CODE_OF_CONDUCT.md).

## License

MIT. A TypeScript rewrite of [node-XMLHttpRequest](https://github.com/driverdan/node-XMLHttpRequest), originally developed by driverdan, with SSL support from [rase-](https://github.com/rase-/node-XMLHttpRequest). Documentation adapted from TypeScript's DOM declarations and the adapted Web Platform Tests keep their own licenses; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
