# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [5.0.1] - 2026-12-24

### Changed

- Node.js 24.22.3 or later is required on Node.js 24, and 26.13.1 or later otherwise.
- The documented TypeScript configuration uses the `ES2024` library instead of `ES2023`, and the bundled types are checked against that only.

### Removed

- Support for Node.js 24.14.1 to 24.22.2 and 25.8.2 to 26.13.0.

### Fixed

- `GET`, `HEAD`, `OPTIONS`, `PUT` and `DELETE` requests are sent again when the server drops a reused connection, instead of failing with a network error.
- Upload progress no longer goes back when the body is sent again.

### Security

- The supported Node.js versions no longer include those that can reuse an HTTPS connection opened with other TLS options, such as a different client certificate passphrase (CVE-2026-123877).

## [5.0.0] - 2026-12-23

A TypeScript rewrite that follows the XMLHttpRequest Standard. See [MIGRATION.md](MIGRATION.md) for the breaking changes.

### Added

- ESM entry point and bundled TypeScript declarations, assignable to the DOM `XMLHttpRequest` types.
- Encoding detection from XML declarations and, for `"document"` responses, HTML `<meta>` tags.
- Real `Event` and `ProgressEvent` objects, `progress` events and the `upload` event target.
- `timeout` and the `timeout` event.
- Request bodies: `URLSearchParams`, `Blob`, `FormData`, array buffer views and, with `documentSerializer`, `Document`.
- Decoding of gzip, deflate, Brotli and Zstandard responses, accepting empty, truncated and raw-deflate bodies like browsers.
- Options `followRedirects`, `maxResponseSize` and `documentSerializer`.
- The `xmlhttprequest-ssl:error` diagnostics channel, which reports why an asynchronous request failed. Synchronous requests throw errors with a `cause`.
- `@types/node` as an optional peer dependency.

### Changed

- Node.js 24.14.1 or later is required, and 25.8.2 or later on Node.js 25.
- `file:` URLs are disabled by default (`allowFileSystemResources: false`) and limited to GET requests for regular files.
- Errors, events, header handling and response decoding follow the standard; see [MIGRATION.md](MIGRATION.md).
- Synchronous requests run in a worker thread instead of a spawned child process, and support `timeout`.
- Requests reuse connections through Node's global agent by default (was `agent: false`).
- The synchronous request warning is a `DeprecationWarning` (code `XHR_SYNC`) emitted once per process.

### Removed

- The `xmlhttprequest-ssl/lib/XMLHttpRequest` deep import.
- Support for Node.js versions below 24.14.1 and for 25.0 to 25.8.1.

### Security

- Cross-origin redirects drop `Authorization`, `Proxy-Authorization`, `Cookie`, URL credentials and client certificates, and fail when an HTTPS agent carries a client certificate or a `secureContext`.
- Responses with more than five chained content codings fail, so a crafted `Content-Encoding` header cannot allocate unbounded decompressors.
- Redirects to URLs with credentials across origins, and to schemes other than `http:` and `https:`, fail.
- Invalid option values throw a `TypeError` instead of falling back to a permissive default.
- `Content-Length` and `Transfer-Encoding` request headers are always ignored, so they cannot corrupt other requests on a shared connection.
- CR, LF and NUL in header names and values are always rejected.
- Releases are published from CI through npm trusted publishing with provenance. The published tarball is the one the tests verified, built in a job without publishing rights.

## Earlier versions

Changes before 5.0.0 are listed in the [commit history](https://github.com/mjwwit/node-XMLHttpRequest/commits/master).
