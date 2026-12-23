# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased] - 5.0.0

A TypeScript rewrite that follows the XMLHttpRequest Standard. See [MIGRATION.md](MIGRATION.md) for the breaking changes.

### Added

- ESM entry point and bundled TypeScript declarations, assignable to the DOM `XMLHttpRequest` types.
- Encoding detection from XML declarations and, for `"document"` responses, HTML `<meta>` tags.
- Real `Event` and `ProgressEvent` objects, `progress` events and the `upload` event target.
- `timeout` and the `timeout` event.
- Request bodies: `URLSearchParams`, `Blob`, `FormData`, array buffer views and, with `documentSerializer`, `Document`.
- Decoding of gzip, deflate, Brotli and Zstandard responses, accepting empty, truncated and raw-deflate bodies like browsers.
- Options `followRedirects`, `maxResponseSize` and `documentSerializer`.

### Changed

- Node.js 24 or later is required.
- `file:` URLs are disabled by default (`allowFileSystemResources: false`) and limited to GET requests for regular files.
- Errors, events, header handling and response decoding follow the standard; see [MIGRATION.md](MIGRATION.md).
- Synchronous requests run in a worker thread instead of a spawned child process, and support `timeout`.
- Requests reuse connections through Node's global agent by default (was `agent: false`).
- The synchronous request warning is a `DeprecationWarning` (code `XHR_SYNC`) emitted once per process.

### Removed

- The `xmlhttprequest-ssl/lib/XMLHttpRequest` deep import.
- Support for Node.js versions below 24.

### Security

- Cross-origin redirects drop `Authorization`, `Proxy-Authorization`, `Cookie`, URL credentials and client certificates, and fail when a custom HTTPS `agent` carries a client certificate.
- Responses with more than five chained content codings fail, so a crafted `Content-Encoding` header cannot allocate unbounded decompressors.
- Redirects to URLs with credentials across origins, and to schemes other than `http:` and `https:`, fail.
- CR, LF and NUL in header names and values are always rejected.
- Releases are published from CI through npm trusted publishing with provenance. The tested tarball is built in a job without publishing rights.

## Earlier versions

Changes before 5.0.0 are listed in the [GitHub releases](https://github.com/mjwwit/node-XMLHttpRequest/releases) and the [commit history](https://github.com/mjwwit/node-XMLHttpRequest/commits/master).
