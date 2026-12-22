# Security policy

## Supported versions

Security fixes are released for the latest major version only.

| Version | Supported |
| ------- | --------- |
| 5.x     | Yes       |
| < 5.0   | No        |

## Reporting a vulnerability

Please don't report vulnerabilities in public issues, pull requests or discussions.

Report them privately through GitHub instead: open the repository's **Security** tab and choose **[Report a vulnerability](https://github.com/mjwwit/node-XMLHttpRequest/security/advisories/new)**. Include the affected version, a description of the impact and, if possible, a minimal reproduction.

The report, the discussion and the fix stay private until a fixed version is released. The advisory is then published, with a CVE where appropriate, and you are credited unless you prefer not to be.

## Scope

In scope are flaws in this library itself, for example leaking credentials on redirects, header injection, bypassing TLS verification or the `file:` restrictions, or crashes and unbounded resource use that the documented options can't prevent.

Out of scope:

- Behavior the [README's Security section](README.md#security) documents, such as requests to private networks (no SSRF protection) or the effect of `rejectUnauthorized: false`, `disableHeaderCheck` or `allowFileSystemResources`.
- Vulnerabilities in Node.js itself; report those to the [Node.js project](https://github.com/nodejs/node/blob/main/SECURITY.md).
