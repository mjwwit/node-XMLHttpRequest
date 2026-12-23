import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { Agent } from 'node:http'
import https, { Agent as HttpsAgent } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSecureContext } from 'node:tls'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isMarkedAsUntransferable, Worker } from 'node:worker_threads'
import { gzipSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { noBody } from '#lib/body.js'
import { normalizeOptions } from '#lib/options.js'
import { performRequest } from '#lib/transport.js'
import { XMLHttpRequest } from '#lib/xhr.js'
import { echo, expectNetworkError, request, send, startServer } from './test-support/xhr.mjs'

let server: Worker
let methodServer: Worker
let url: string
let tlsURL: string
let methodURLs: { http: string; https: string }
const directory = mkdtempSync(join(tmpdir(), 'xhr-resources-'))
const textURL = pathToFileURL(join(directory, 'text with spaces.txt')).href
const binaryURL = pathToFileURL(join(directory, 'binary')).href
const fifoURL = pathToFileURL(join(directory, 'fifo')).href
const binary = Buffer.from('0000803f0000a0400000c0400000e040', 'hex')

beforeAll(async () => {
	;({ server, url, tlsURL } = await startServer())
	methodServer = new Worker(new URL('./test-support/method-server.mts', import.meta.url))
	;[methodURLs] = (await once(methodServer, 'message')) as [typeof methodURLs]
	writeFileSync(new URL(textURL), 'Hello World')
	writeFileSync(new URL(binaryURL), binary)
	if (process.platform !== 'win32') {
		execFileSync('mkfifo', [fileURLToPath(fifoURL)])
	}
})

afterAll(async () => {
	await server.terminate()
	await methodServer.terminate()
	rmSync(directory, { recursive: true, force: true })
})

it('reports unsolicited HTTP upgrades as asynchronous network errors', async () => {
	const xhr = new XMLHttpRequest()
	xhr.open('GET', url + '/upgrade')

	await expectNetworkError(xhr, false)

	expect(xhr.status).toBe(0)
})

it('fails instead of bypassing a custom agent when a redirect changes the scheme', async () => {
	const agent = new Agent()
	const xhr = new XMLHttpRequest({ agent, rejectUnauthorized: false })
	xhr.open('GET', url + '/redirect?to=' + encodeURIComponent(tlsURL + '/echo'))

	try {
		await expectNetworkError(xhr, false)

		expect(xhr.status).toBe(0)
	} finally {
		agent.destroy()
	}
})

it.each([
	[
		'an agent with a secureContext',
		() => ({
			agent: new HttpsAgent({ secureContext: createSecureContext(clientCertificateOptions()) }),
		}),
	],
	[
		'a global agent with a certificate',
		() => {
			https.globalAgent = new HttpsAgent(clientCertificateOptions())
			return {}
		},
	],
])('refuses redirects to another origin with %s', async (_, options) => {
	const originalAgent = https.globalAgent
	try {
		const xhr = new XMLHttpRequest({ ...options(), rejectUnauthorized: false })
		xhr.open('GET', tlsURL + crossOriginTLSPath())

		await expectNetworkError(xhr, false)
	} finally {
		https.globalAgent = originalAgent
	}
})

it.each([
	['refuses', 'another origin', () => crossOriginTLSPath(), 0],
	['follows', 'the same origin', () => '/redirect', 200],
])('%s redirects to %s with a client certificate agent', async (_, __, path, expectedStatus) => {
	const certificate = clientCertificateOptions()
	const agent = new HttpsAgent({ ...certificate, ca: certificate.cert })
	const xhr = new XMLHttpRequest({ agent })
	xhr.open('GET', tlsURL + path())

	try {
		if (expectedStatus === 0) {
			await expectNetworkError(xhr, false)
		} else {
			await send(xhr, false)
		}

		expect(xhr.status).toBe(expectedStatus)
	} finally {
		agent.destroy()
	}
})

it('rejects unsolicited HTTP upgrades with unlimited synchronous timeout', async () => {
	const worker = new Worker(new URL('./test-support/isolated-sync-request.mts', import.meta.url), {
		workerData: url + '/upgrade',
	})

	try {
		const [result] = await once(worker, 'message', { signal: AbortSignal.timeout(3000) })

		expect(result).toEqual({
			error: 'NetworkError',
			readyState: 4,
			status: 0,
			statusText: '',
			responseText: '',
			events: [],
		})
	} finally {
		await worker.terminate()
	}
})

it.each(['/text', '/binary', '/gzip'])(
	'returns %s response bytes in a buffer the sync worker can transfer',
	async (path) => {
		const result = await performRequest(
			{
				url: url + path,
				method: 'GET',
				headers: {},
				headerNames: {},
				body: noBody,
				options: normalizeOptions({}),
			},
			new AbortController().signal,
		)

		expect(result.bytes.byteLength).toBeGreaterThan(0)
		expect(isMarkedAsUntransferable(result.bytes.buffer)).toBe(false)
	},
)

it.each([
	['an encoded', '/encoded?codings=gzip', false],
	['an identity', '/fixed-headers', true],
])('reports progress for %s response against its decoded length', async (_, path, computable) => {
	const xhr = new XMLHttpRequest()
	const progress: [number, number, boolean][] = []
	xhr.onprogress = (event) => progress.push([event.loaded, event.total, event.lengthComputable])
	xhr.open('GET', url + path)

	await send(xhr, false)

	const size = Buffer.byteLength(xhr.responseText)
	expect(progress.at(-1)).toEqual([size, computable ? size : 0, computable])
})

it.each([
	['HTTP', () => url, {}, 'gzip, deflate'],
	['HTTPS', () => tlsURL, {}, 'gzip, deflate, br, zstd'],
	['a Range request', () => url, { range: 'bytes=0-1' }, 'identity'],
])('sends the Accept-Encoding that fetch sends for %s', async (_, base, headers, expected) => {
	const xhr = new XMLHttpRequest({ rejectUnauthorized: false })
	xhr.open('GET', base() + '/echo')
	for (const [name, value] of Object.entries(headers)) {
		xhr.setRequestHeader(name, value)
	}

	await send(xhr, false)

	const echoed = echo(xhr)
	expect(echoed.headers['accept-encoding']).toBe(expected)
})

it('keeps an Accept-Encoding set with disableHeaderCheck', async () => {
	const xhr = new XMLHttpRequest({ disableHeaderCheck: true })
	xhr.open('GET', url + '/echo')
	xhr.setRequestHeader('Accept-Encoding', 'br')

	await send(xhr, false)

	const echoed = echo(xhr)
	expect(echoed.headers['accept-encoding']).toBe('br')
})

describe.each([false, true])('sync=%s', (sync) => {
	it.each(['none', 'connection', 'upgrade'])(
		'rejects malformed HTTP 101 responses with %s headers',
		async (headers) => {
			const xhr = new XMLHttpRequest({ syncPolicy: 'enabled' })
			xhr.open('GET', methodURLs.http + '/upgrade?headers=' + headers, !sync)

			await expectNetworkError(xhr, sync)

			expect(xhr.status).toBe(0)
		},
	)

	it.each(['http', 'https'] as const)(
		'preserves custom method casing over %s',
		async (protocol) => {
			for (const method of ['pAtCh', 'patch', 'PATCH', 'eGg']) {
				const xhr = new XMLHttpRequest({
					syncPolicy: 'enabled',
					rejectUnauthorized: false,
					disableHeaderCheck: true,
				})
				xhr.open(method, methodURLs[protocol] + '/echo', !sync)
				xhr.setRequestHeader('Expect', '100-continue')
				xhr.setRequestHeader('X-Custom', 'retained')

				await send(xhr, sync, 'payload ✓')

				expect(xhr.status).toBe(200)
				expect(echo(xhr)).toMatchObject({
					method,
					body: 'payload ✓',
					headers: { expect: '100-continue', 'x-custom': 'retained' },
				})
			}
		},
	)

	it.each([301, 302, 303, 307, 308])(
		'handles custom method casing through %s redirects',
		async (status) => {
			const xhr = new XMLHttpRequest({ syncPolicy: 'enabled' })
			xhr.open('pAtCh', methodURLs.http + '/?redirect=' + status, !sync)

			await send(xhr, sync, 'payload')

			expect(xhr.status).toBe(200)
			expect(echo(xhr)).toMatchObject({
				method: status === 303 ? 'GET' : 'pAtCh',
				body: status === 303 ? '' : 'payload',
				path: '/echo',
			})
		},
	)

	it.each([
		'gzip',
		'GZip',
		'x-GZip',
		'DEFLATE',
		'BR',
		'gzip, br',
		'br, gzip',
		'gzip, deflate, br',
		'zstd',
		'zstd, gzip',
		'gzip, gzip',
		'gzip,',
		', gzip',
		'gzip,,br',
		', gzip, , br,',
	])('decodes content codings %s', async (codings) => {
		const xhr = await request(url + '/encoded?codings=' + encodeURIComponent(codings), sync)

		expect(xhr.status).toBe(200)
		expect(xhr.responseText).toBe('compressed ✓')
		expect(xhr.getResponseHeader('content-encoding')).toBe(codings)
	})

	it.each([
		['an empty gzip body', 'codings=gzip&empty', ''],
		['an empty brotli body', 'codings=br&empty', ''],
		['an empty zstd body', 'codings=zstd&empty', ''],
		['raw deflate', 'codings=deflate&raw', 'compressed ✓'],
		['a newline after the gzip trailer', 'codings=gzip&trailing', 'compressed ✓'],
		['a newline after deflate data', 'codings=deflate&trailing', 'compressed ✓'],
		['a newline after raw deflate data', 'codings=deflate&raw&trailing', 'compressed ✓'],
		['identity in the coding list', 'codings=gzip,identity', 'compressed ✓'],
		['five codings', 'codings=gzip,br,gzip,deflate,zstd', 'compressed ✓'],
	])('accepts %s, as browsers do', async (_, query, text) => {
		const xhr = await request(url + '/encoded?' + query, sync)

		expect(xhr.status).toBe(200)
		expect(xhr.responseText).toBe(text)
	})

	it('rejects more than five content codings', async () => {
		const xhr = new XMLHttpRequest({ syncPolicy: 'enabled' })
		xhr.open('GET', url + '/encoded?codings=gzip,gzip,gzip,gzip,gzip,gzip', !sync)

		await expectNetworkError(xhr, sync)

		expect(xhr.status).toBe(0)
	})

	it.each(['', ',', ' , , '])('passes through an empty coding list %j', async (codings) => {
		const xhr = await request(url + '/encoded?codings=' + encodeURIComponent(codings), sync)

		expect(xhr.status).toBe(200)
		expect(xhr.responseText).toBe('compressed ✓')
	})

	it.each(['inner', 'outer'])('rejects corrupt %s compressed layers', async (layer) => {
		const xhr = new XMLHttpRequest({ syncPolicy: 'enabled' })
		xhr.open('GET', url + '/encoded?codings=gzip,br&corrupt=' + layer, !sync)

		await expectNetworkError(xhr, sync)

		expect(xhr.status).toBe(0)
	})

	it('preserves encoded bytes when the coding list includes an unsupported coding', async () => {
		const xhr = new XMLHttpRequest({ syncPolicy: 'enabled' })
		xhr.open('GET', url + '/encoded?codings=unsupported,gzip', !sync)
		xhr.responseType = 'arraybuffer'

		await send(xhr, sync)

		expect(xhr.status).toBe(200)
		expect(Buffer.from(xhr.response as ArrayBuffer)).toEqual(gzipSync('compressed ✓'))
	})

	it.each([
		['HEAD', 200],
		['GET', 204],
		['GET', 304],
	] as const)('ignores content coding for bodyless %s %s responses', async (method, status) => {
		const xhr = new XMLHttpRequest({ syncPolicy: 'enabled' })
		xhr.open(method, url + `/encoded?codings=gzip,br&corrupt=outer&status=${status}`, !sync)

		await send(xhr, sync)

		expect(xhr.status).toBe(status)
		expect(xhr.responseText).toBe('')
	})

	it('reads local text and exact binary file bytes when allowed', async () => {
		const text = await request(textURL, sync, undefined, { allowFileSystemResources: true })

		expect(text.status).toBe(200)
		expect(text.responseText).toBe('Hello World')

		const xhr = new XMLHttpRequest({ syncPolicy: 'enabled', allowFileSystemResources: true })
		xhr.open('GET', binaryURL, !sync)
		xhr.responseType = 'arraybuffer'

		await send(xhr, sync)

		expect(xhr.status).toBe(200)
		expect(xhr.response).toBeInstanceOf(ArrayBuffer)
		expect(Buffer.from(xhr.response as ArrayBuffer)).toEqual(binary)
	})

	it.each([
		['by default', {}],
		['when explicitly disabled', { allowFileSystemResources: false }],
	])('rejects local files %s', async (_, options) => {
		const xhr = new XMLHttpRequest({ syncPolicy: 'enabled', ...options })
		xhr.open('GET', textURL, !sync)

		await expectNetworkError(xhr, sync)

		expect(xhr.status).toBe(0)
	})

	it.each([
		['directories', pathToFileURL(directory).href],
		['remote file hosts', 'file://example.com/share/file.txt'],
		...(process.platform === 'win32'
			? []
			: [
					['character devices', 'file:///dev/zero'],
					['FIFOs', fifoURL],
				]),
	])('rejects %s even when local files are allowed', async (_, target) => {
		const xhr = new XMLHttpRequest({ syncPolicy: 'enabled', allowFileSystemResources: true })
		xhr.open('GET', target, !sync)

		await expectNetworkError(xhr, sync)

		expect(xhr.status).toBe(0)
	})

	it.each([
		['HTTP', () => url + '/text', 12],
		['data:', () => 'data:,Hello world!', 12],
		['file:', () => textURL, 11],
	])('accepts %s responses up to maxResponseSize', async (_, target, size) => {
		const xhr = await request(target(), sync, undefined, {
			allowFileSystemResources: true,
			maxResponseSize: size,
		})

		expect(xhr.status).toBe(200)
		expect(xhr.response).toHaveLength(size)
	})

	it.each([
		['HTTP', () => url + '/text', 11],
		['decompressed HTTP', () => url + '/gzip-bomb', 1_000_000],
		['data:', () => 'data:,Hello world!', 11],
		['file:', () => textURL, 10],
	])('rejects %s responses over maxResponseSize', async (_, target, size) => {
		const xhr = new XMLHttpRequest({
			syncPolicy: 'enabled',
			allowFileSystemResources: true,
			maxResponseSize: size,
		})
		xhr.open('GET', target(), !sync)

		await expectNetworkError(xhr, sync)

		expect(xhr.status).toBe(0)
	})

	it.each(['ftp://127.0.0.1/file.txt', 'ws://127.0.0.1/', 'blob:http://127.0.0.1/id'])(
		'rejects the unsupported scheme of %s',
		async (target) => {
			const xhr = new XMLHttpRequest({ syncPolicy: 'enabled' })
			xhr.open('GET', target, !sync)

			await expectNetworkError(xhr, sync)
		},
	)

	it('rejects a missing local file', async () => {
		const xhr = new XMLHttpRequest({ syncPolicy: 'enabled', allowFileSystemResources: true })
		xhr.open('GET', pathToFileURL(join(directory, 'missing.txt')).href, !sync)

		await expectNetworkError(xhr, sync)
	})

	it.each([
		['sends a passphrase-protected PFX client certificate', { passphrase: 'secret' }, true],
		['rejects a PFX with the wrong passphrase', { passphrase: 'wrong' }, false],
		['rejects an unknown cipher list', { passphrase: 'secret', ciphers: 'NO-SUCH-CIPHER' }, false],
	])('%s', async (_, options, succeeds) => {
		const xhr = new XMLHttpRequest({
			syncPolicy: 'enabled',
			rejectUnauthorized: false,
			pfx: readFileSync(new URL('./test-support/tls/client.pfx', import.meta.url)),
			...options,
		})
		xhr.open('GET', tlsURL + '/echo', !sync)

		if (!succeeds) {
			await expectNetworkError(xhr, sync)
			return
		}

		await send(xhr, sync)

		expect(echo(xhr)).toMatchObject({ clientCertificate: true })
	})

	it('rejects non-GET local file requests', async () => {
		const xhr = new XMLHttpRequest({ syncPolicy: 'enabled', allowFileSystemResources: true })
		xhr.open('POST', textURL, !sync)

		await expectNetworkError(xhr, sync)

		expect(xhr.status).toBe(0)
	})

	it('does not expose a body for HEAD data URLs', async () => {
		const xhr = new XMLHttpRequest({ syncPolicy: 'enabled' })
		const progress: number[] = []
		xhr.onprogress = (event) => progress.push(event.loaded)
		xhr.open('HEAD', 'data:,hello', !sync)

		await send(xhr, sync)

		expect(xhr.status).toBe(200)
		expect(xhr.responseText).toBe('')
		expect(progress.every((loaded) => loaded === 0)).toBe(true)
	})

	it.each([
		['percent escaping', 'data:,Hello%20World', 'Hello World'],
		['literal spaces', 'data:, Hello World', ' Hello World'],
		['non-final base64 metadata', 'data:base64;example=1;args=2,Hello%20World', 'Hello World'],
		['base64', 'data:text;base64,SGVsbG8gV29ybGQ=', 'Hello World'],
		['base64 whitespace', 'data:text;base64,SGV sbG8gV\n29ybGQ=', 'Hello World'],
		['escaped base64 whitespace', 'data:text;base64,SGV%20sbG8gV%0a29ybGQ=', 'Hello World'],
		['unpadded base64', 'data:text;base64,SGVsbG8gV29ybGQ', 'Hello World'],
	])('decodes data URL: %s', async (_name, dataURL, expected) => {
		const xhr = await request(dataURL, sync)

		expect(xhr.status).toBe(200)
		expect(xhr.responseText).toBe(expected)
	})

	it.each([
		'data:text;base64,SGV&&&&sbG8gV{29ybGQ=',
		'data:text;base64,SGV%26%26%26%26sbG8gV%7B29ybGQ%3D',
		'data:text;base64,SGVsbG8gV29ybGQ==',
	])('rejects malformed data URL: %s', async (dataURL) => {
		const xhr = new XMLHttpRequest({ syncPolicy: 'enabled' })
		xhr.open('GET', dataURL, !sync)

		await expectNetworkError(xhr, sync)

		expect(xhr.status).toBe(0)
	})

	it.each(['GET', 'POST', 'HEAD', 'PUT', 'DELETE', 'OPTIONS'])(
		'sends %s with correct path',
		async (method) => {
			const xhr = new XMLHttpRequest({ syncPolicy: 'enabled' })
			xhr.open(method.toLowerCase(), url + '/' + method, !sync)

			await send(xhr, sync)

			expect(xhr.status).toBe(200)
			expect(xhr.getResponseHeader('x-method')).toBe(method)

			const result = xhr.responseText ? echo(xhr) : undefined

			expect([result?.method, result?.path, xhr.responseText === '']).toEqual(
				method === 'HEAD' ? [undefined, undefined, true] : [method, '/' + method, false],
			)
		},
	)

	it('fails a redirect with more than one Location header', async () => {
		const xhr = new XMLHttpRequest({ syncPolicy: 'enabled' })
		xhr.open('GET', url + '/duplicate-location', !sync)

		await expectNetworkError(xhr, sync)

		expect(xhr.status).toBe(0)
	})

	it('returns redirect responses unfollowed when followRedirects is none', async () => {
		const xhr = await request(url + '/redirect', sync, undefined, { followRedirects: 'none' })

		expect(xhr.status).toBe(302)
		expect(xhr.getResponseHeader('location')).toBe('/echo')
		expect(xhr.responseURL).toBe(url + '/redirect')
	})

	it.each([
		['follows', 'all', 200],
		['follows', 'no-downgrade', 200],
		['returns', 'none', 302],
	] as const)(
		'%s HTTPS redirects when followRedirects is %s',
		async (_, followRedirects, status) => {
			const xhr = await request(tlsURL + '/redirect', sync, undefined, {
				followRedirects,
				rejectUnauthorized: false,
			})

			expect(xhr.status).toBe(status)
		},
	)

	it('follows HTTPS to HTTP redirects by default', async () => {
		const xhr = await request(tlsURL + downgradePath(), sync, undefined, {
			rejectUnauthorized: false,
		})

		expect(xhr.status).toBe(200)
		expect(xhr.responseURL).toBe(url + '/echo')
	})

	it('rejects HTTPS to HTTP redirects when followRedirects is no-downgrade', async () => {
		const xhr = new XMLHttpRequest({
			syncPolicy: 'enabled',
			followRedirects: 'no-downgrade',
			rejectUnauthorized: false,
		})
		xhr.open('GET', tlsURL + downgradePath(), !sync)

		await expectNetworkError(xhr, sync)

		expect(xhr.status).toBe(0)
	})

	it.each([
		['keeps', 'the same origin', () => tlsURL + '/redirect', true],
		['drops', 'another origin', () => tlsURL + crossOriginTLSPath(), false],
	])('%s the client certificate on redirects to %s', async (_, __, target, clientCertificate) => {
		const xhr = await request(target(), sync, undefined, {
			...clientCertificateOptions(),
			rejectUnauthorized: false,
		})

		expect(xhr.status).toBe(200)
		expect(echo(xhr)).toMatchObject({ clientCertificate })
	})

	it.each(['/chain?remaining=20', '/unsafe'])('rejects redirects: %s', async (path) => {
		const xhr = new XMLHttpRequest({ syncPolicy: 'enabled', maxRedirects: 10 })
		xhr.open('GET', url + path, !sync)

		await expectNetworkError(xhr, sync)

		expect(xhr.status).toBe(0)
	})
})

const downgradePath = (): string => '/redirect?to=' + encodeURIComponent(url + '/echo')

const crossOriginTLSPath = (): string => {
	const target = new URL(tlsURL + '/echo')
	target.hostname = 'localhost'

	return '/redirect?to=' + encodeURIComponent(target.href)
}

const clientCertificateOptions = (): { key: Buffer; cert: Buffer } => ({
	key: readFileSync(new URL('./test-support/tls/key.pem', import.meta.url)),
	cert: readFileSync(new URL('./test-support/tls/cert.pem', import.meta.url)),
})
