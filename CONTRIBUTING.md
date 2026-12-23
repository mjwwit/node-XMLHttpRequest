# Contributing

Thanks for helping improve xmlhttprequest-ssl. Bug reports, fixes and tests are all welcome.

- **Bugs and features:** open an [issue](https://github.com/mjwwit/node-XMLHttpRequest/issues/new/choose) first for anything larger than a small fix, so we can agree on the approach.
- **Security issues:** don't open an issue; follow [SECURITY.md](SECURITY.md).
- **Conduct:** this project follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Guidelines

- Behavior follows the [XMLHttpRequest Standard](https://xhr.spec.whatwg.org/), and where it is silent, the [Fetch Standard](https://fetch.spec.whatwg.org/) and browsers. A change that deviates from the standard needs a reason, a test and an entry in the README's [Differences from the standard](README.md#differences-from-the-standard).
- Every fix comes with a test that fails without it.
- Prefer readable code over comments: extract and name functions instead of explaining code.
- Keep the package free of runtime dependencies.
- Commit messages use [Conventional Commits](https://www.conventionalcommits.org/) in lowercase, for example `fix: keep upload events after redirect`.
- Update [CHANGELOG.md](CHANGELOG.md) under "Unreleased" for user-facing changes.

## Development

Use Node 24.22.3 or later on Node 24, or 26.13.1 or later (`.node-version` names the version CI checks with) and pnpm 12 (the exact version is pinned in `package.json`; [Corepack](https://nodejs.org/api/corepack.html) or `npm install --global pnpm` install it).

```sh
pnpm install --frozen-lockfile
pnpm check
```

`pnpm check` runs every gate that CI runs:

| Command              | What it does                                                         |
| -------------------- | -------------------------------------------------------------------- |
| `pnpm lint`          | Oxlint, including type-aware rules                                   |
| `pnpm format:check`  | Oxfmt formatting check (`pnpm format` fixes it)                      |
| `pnpm test:coverage` | Vitest with V8 coverage and the thresholds in `vitest.config.mts`    |
| `pnpm typecheck`     | TypeScript 7 over the source, tests, example and package type checks |
| `pnpm test:package`  | Packs the package and checks it as a consumer would                  |

`pnpm-workspace.yaml` makes pnpm refuse dependency versions younger than seven days, dependency build scripts, peer dependency mismatches, packages whose publish trust level dropped and dependencies from Git or tarball URLs.

### Tests

`pnpm test` builds `dist` before running Vitest, and again before each rerun in watch mode (`pnpm vitest`). Tests run the built CommonJS output, because the synchronous transport worker needs compiled JavaScript. They import it through the package's private `#lib/*` alias, which typechecks against `src`. `pnpm typecheck` needs a build because the example and the package export checks resolve the published types.

The test build includes source maps, so coverage is reported against `src`. The published build has none.

Tests live next to the modules they cover. Notable files:

- `src/security.test.mts`: credential stripping on redirects, TLS verification and header injection.
- `src/wpt.test.mts`: adapted [Web Platform Tests](https://github.com/web-platform-tests/wpt/tree/master/xhr), with provenance, license and adaptations in [src/wpt.test.md](src/wpt.test.md). This is not a claim of complete WPT conformance.
- `src/performance.test.mts`: a 400 MB transfer whose download must finish within five seconds (25 on GitHub's slower Macs); it runs alone after all other tests.
- `src/test-support/`: shared HTTP and TLS fixtures, excluded from the build. The test certificates expire in 2036.

### Package checks

`pnpm test:package` runs `scripts/package.mts` with Node. It packs the package (including the `prepack` build), lints the tarball with publint and checks its type resolution with Are the Types Wrong. Then it runs and typechecks the fixtures in `scripts/fixtures/package` against the extracted package with `NodeNext` and `Bundler` module resolution. It also asserts that internal paths such as `dist/xhr.js` can't be imported and that no source maps are shipped.

### Example

```sh
pnpm build
node example/demo.mts
```

The example requests a `data:` URL. Pass another URL as the first argument, for example `node example/demo.mts https://example.com`.

### Code layout

`src/xhr.ts` owns the API and state transitions. Separate modules handle events, headers, request bodies, response data, text decoding and encoding detection, MIME types, options, diagnostics, HTTP transport, content decoding, `data:` and `file:` resources, and the synchronous worker bridge with its shared protocol.

## Continuous integration

CI runs `pnpm check` on Linux, and the tests and package checks on Linux, macOS and Windows with Node 24 and 26. CodeQL, OSV-Scanner and zizmor scan the code, the lockfile and the workflows. OSV-Scanner only reports: its findings show up as annotations and in the Security tab without failing the check. A vulnerable runtime dependency does fail, through `pnpm audit --prod`. Dependabot proposes weekly grouped npm and GitHub Actions updates after a seven-day cooldown; actions are pinned by commit SHA.

Repository rulesets require these checks to pass before a pull request can merge into `master` and before a `v*` tag can be created. The macOS jobs are not required, because GitHub cancels them when it has no macOS runner available; look at their result before merging or releasing. They run on Intel, because GitHub is short on Apple silicon runners. The rulesets list the checks by name, so update them when a job or a Node version in the test matrix changes.

## Releasing

For maintainers:

1. Bump `version` in `package.json`, move the "Unreleased" changelog entries under the new version, and merge that through a pull request.
2. Wait until the required checks on `master` have passed; GitHub refuses the release tag before that. Then publish a GitHub release with tag `v<version>`. Mark pre-releases as such to publish them under the `next` dist-tag.
3. The release workflow checks the tag against `package.json`, runs `pnpm check` and stages the version on npm with provenance through trusted publishing (OIDC). No npm token is stored.
4. Approve the staged version with two-factor authentication on npmjs.com or with `npm stage approve <stage-id>` (`npm stage list xmlhttprequest-ssl` shows the ID). Only then does it go live.
