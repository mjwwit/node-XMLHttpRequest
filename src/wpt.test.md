# Web Platform Test adaptations

`wpt.test.mts` adapts these upstream cases to Vitest and a Node worker HTTP fixture:

- https://github.com/web-platform-tests/wpt/blob/master/xhr/abort-during-unsent.any.js
- https://github.com/web-platform-tests/wpt/blob/master/xhr/abort-during-open.any.js
- https://github.com/web-platform-tests/wpt/blob/master/xhr/abort-during-done.window.js
- https://github.com/web-platform-tests/wpt/blob/master/xhr/abort-during-loading.window.js
- https://github.com/web-platform-tests/wpt/blob/master/xhr/abort-event-order.htm
- https://github.com/web-platform-tests/wpt/blob/master/xhr/data-uri.htm
- https://github.com/web-platform-tests/wpt/blob/master/xhr/event-error-order.sub.html
- https://github.com/web-platform-tests/wpt/blob/master/xhr/event-loadstart-upload.any.js
- https://github.com/web-platform-tests/wpt/blob/master/xhr/event-readystatechange-loaded.any.js
- https://github.com/web-platform-tests/wpt/blob/master/xhr/event-timeout-order.any.js
- https://github.com/web-platform-tests/wpt/blob/master/xhr/event-upload-progress.any.js
- https://github.com/web-platform-tests/wpt/blob/master/xhr/getallresponseheaders.htm
- https://github.com/web-platform-tests/wpt/blob/master/xhr/getallresponseheaders-after-reuse.html
- https://github.com/web-platform-tests/wpt/blob/master/xhr/getallresponseheaders-status.htm
- https://github.com/web-platform-tests/wpt/blob/master/xhr/overridemimetype-blob.html
- https://github.com/web-platform-tests/wpt/blob/master/xhr/overridemimetype-done-state.any.js
- https://github.com/web-platform-tests/wpt/blob/master/xhr/overridemimetype-edge-cases.window.js
- https://github.com/web-platform-tests/wpt/blob/master/xhr/overridemimetype-headers-received-state-force-shiftjis.htm
- https://github.com/web-platform-tests/wpt/blob/master/xhr/overridemimetype-invalid-mime-type.htm
- https://github.com/web-platform-tests/wpt/blob/master/xhr/overridemimetype-loading-state.htm
- https://github.com/web-platform-tests/wpt/blob/master/xhr/overridemimetype-open-state-force-utf-8.htm
- https://github.com/web-platform-tests/wpt/blob/master/xhr/overridemimetype-unsent-state-force-shiftjis.any.js
- https://github.com/web-platform-tests/wpt/blob/master/xhr/responsetype.any.js
- https://github.com/web-platform-tests/wpt/blob/master/xhr/send-content-type-string.htm
- https://github.com/web-platform-tests/wpt/blob/master/xhr/send-redirect.htm
- https://github.com/web-platform-tests/wpt/blob/master/xhr/send-redirect-bogus.sub.htm
- https://github.com/web-platform-tests/wpt/blob/master/xhr/send-redirect-infinite.htm
- https://github.com/web-platform-tests/wpt/blob/master/xhr/send-redirect-no-location.htm
- https://github.com/web-platform-tests/wpt/blob/master/xhr/send-redirect-post-upload.htm
- https://github.com/web-platform-tests/wpt/blob/master/xhr/setrequestheader-header-allowed.htm
- https://github.com/web-platform-tests/wpt/blob/master/xhr/setrequestheader-header-forbidden.htm
- https://github.com/web-platform-tests/wpt/blob/master/xhr/XMLHttpRequest-withCredentials.any.js
- `.asis` responses from https://github.com/web-platform-tests/wpt/tree/master/xhr/resources, copied into `test-support/http-server.mts`
- Event recording from https://github.com/web-platform-tests/wpt/blob/master/xhr/resources/xmlhttprequest-event-order.js, ported to `recordEvents()` in `test-support/xhr.mts`

Copyright © web-platform-tests contributors. BSD 3-Clause license: [WPT-LICENSE.md](../licenses/WPT-LICENSE.md).

Browser harness callbacks become awaited Vitest assertions; resource URLs use an isolated HTTP server; worker-style synchronous semantics apply on Node. Trickle timing is shortened while retaining multiple response chunks. Other colocated tests independently check the WHATWG XHR algorithms and Node extensions.

Adaptations beyond the harness:

- Python resources become routes on the test server: `status.py` is `/status`, `redirect.py` is `/redirect` (a chained redirect repeats the status code, as `redirect.py` does), `content.py` and `inspect-headers.py` are the `/echo` route, and `.asis` files are served byte for byte by a raw TCP server.
- Timeout and abort-while-uploading cases send 32 MiB to a route that never reads, because a 12-byte body finishes uploading on loopback before a 5 ms timeout.
- Hosts that never resolve become `http://127.0.0.1:1/`, which refuses connections without a DNS lookup.
- Node's HTTP server rejects unknown methods, so the `CHICKEN` redirect uses the raw method server.
- The POST-redirect test expects a LOADING state for GET redirects too, because the echo route always returns a body.
- `responseType` follows worker semantics: it can be set on synchronous requests. `"document"` is supported, as in a window.
- `headers-some-are-empty.asis` and `header-content-length-twice.asis` are network errors, because Node's HTTP parser rejects `\v`/`\f` in header values and duplicate `Content-Length` headers.
- The `abort-during-done` subtest that aborts a synchronous request inside `readystatechange` is not adapted: it expects `status` 200 after `abort()`, which contradicts the spec's abort steps.

These are selected adaptations, not a claim that the complete WPT suite passes. Browser CORS, cookie storage, Window lifecycle, built-in DOM parsing, service workers and navigation are outside this Node implementation's contract.
