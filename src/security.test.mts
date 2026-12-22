import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { XMLHttpRequest } from '#lib/xhr.js'
import {
	echo,
	expectNetworkError,
	send,
	startServer,
	type TestServer,
} from './test-support/xhr.mjs'

let server: TestServer

beforeAll(async () => {
	server = await startServer()
})

afterAll(async () => {
	await server.server.terminate()
})

const credentialHeaders: Record<string, string> = {
	authorization: 'Bearer secret',
	'proxy-authorization': 'Basic c2VjcmV0',
	cookie: 'session=secret',
}

describe.each([false, true])('sync=%s', (sync) => {
	it.each([
		['keeps', 'a same-origin', () => server.url, () => server.url + '/echo', true],
		['strips', 'a cross-origin', () => server.url, () => server.otherURL + '/echo', false],
		['strips', 'an HTTPS to HTTP', () => server.tlsURL, () => server.url + '/echo', false],
	])('%s credentials on %s redirect', async (_, __, from, to, kept) => {
		const xhr = new XMLHttpRequest({
			syncPolicy: 'enabled',
			disableHeaderCheck: true,
			rejectUnauthorized: false,
		})
		xhr.open('GET', redirectTo(from(), to()), !sync, 'user', 'password')
		for (const [name, value] of Object.entries(credentialHeaders)) {
			xhr.setRequestHeader(name, value)
		}

		await send(xhr, sync)

		expect(xhr.status).toBe(200)
		expect(new URL(xhr.responseURL).password).toBe(kept ? 'password' : '')
		expect(sentCredentialHeaders(echo(xhr).headers)).toEqual(kept ? credentialHeaders : {})
	})

	it('rejects a cross-origin redirect whose Location carries credentials', async () => {
		const target = new URL(server.otherURL + '/echo')
		target.username = 'attacker'
		target.password = 'secret'
		const xhr = new XMLHttpRequest({ syncPolicy: 'enabled' })
		xhr.open('GET', redirectTo(server.url, target.href), !sync)

		await expectNetworkError(xhr, sync)
	})

	it.each([
		['an untrusted certificate', () => server.tlsURL + '/echo', {}],
		[
			'a certificate for another host name',
			() => server.mismatchedTLSURL + '/echo',
			{ ca: readFileSync(new URL('./test-support/tls/other-cert.pem', import.meta.url)) },
		],
	])('rejects %s', async (_, target, options) => {
		const xhr = new XMLHttpRequest({ syncPolicy: 'enabled', ...options })
		xhr.open('GET', target(), !sync)

		await expectNetworkError(xhr, sync)
	})

	it('connects to a host name mismatch only when verification is disabled', async () => {
		const xhr = new XMLHttpRequest({ syncPolicy: 'enabled', rejectUnauthorized: false })
		xhr.open('GET', server.mismatchedTLSURL + '/echo', !sync)

		await send(xhr, sync)

		expect(xhr.status).toBe(200)
	})
})

it.each([
	['value', 'X-Test', 'a\r\nInjected: 1'],
	['value', 'X-Test', 'a\nInjected: 1'],
	['value', 'X-Test', 'a\rInjected: 1'],
	['value', 'X-Test', 'a\0b'],
	['name', 'X-Test\r\nInjected', '1'],
])('rejects CR, LF and NUL in a header %s even with disableHeaderCheck', (_, name, value) => {
	const xhr = new XMLHttpRequest({ disableHeaderCheck: true })
	xhr.open('GET', server.url + '/echo')

	expect(() => xhr.setRequestHeader(name, value)).toThrow(
		expect.objectContaining({ name: 'SyntaxError' }),
	)
})

const redirectTo = (origin: string, target: string): string =>
	`${origin}/redirect?to=${encodeURIComponent(target)}`

const sentCredentialHeaders = (headers: Record<string, string>): Record<string, string> =>
	Object.fromEntries(Object.entries(headers).filter(([name]) => name in credentialHeaders))
