# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased] - 5.0.0

A TypeScript rewrite that follows the XMLHttpRequest Standard. See [MIGRATION.md](MIGRATION.md) for the breaking changes.

### Added

- ESM entry point and bundled TypeScript declarations, assignable to the DOM `XMLHttpRequest` types.
- Real `Event` and `ProgressEvent` objects, `progress` events and the `upload` event target.
- `timeout` and the `timeout` event.
- Request bodies: `URLSearchParams`, `Blob`, `FormData`, array buffer views and, with `documentSerializer`, `Document`.
- Decoding of gzip, deflate, Brotli and Zstandard responses.
- Options `followRedirects`, `maxResponseSize` and `documentSerializer`.

### Changed

- Node.js 24 or later is required.
- `file:` URLs are disabled by default (`allowFileSystemResources: false`) and limited to GET requests for regular files.
- Errors, events, header handling and response decoding follow the standard; see [MIGRATION.md](MIGRATION.md).
- Synchronous requests run in a worker thread instead of a spawned child process, and support `timeout`.
- The synchronous request warning is a `DeprecationWarning` (code `XHR_SYNC`) emitted once per process.

### Removed

- The `xmlhttprequest-ssl/lib/XMLHttpRequest` deep import.
- Support for Node.js versions below 24.

### Security

- Cross-origin redirects drop `Authorization`, `Proxy-Authorization`, `Cookie`, URL credentials and client certificates.
- Redirects to URLs with credentials across origins, and to schemes other than `http:` and `https:`, fail.
- CR, LF and NUL in header names and values are always rejected.
- Releases are published from CI through npm trusted publishing with provenance.

## Earlier versions

Changes before 5.0.0 are listed in the [GitHub releases](https://github.com/mjwwit/node-XMLHttpRequest/releases) and the [commit history](https://github.com/mjwwit/node-XMLHttpRequest/commits/master).
