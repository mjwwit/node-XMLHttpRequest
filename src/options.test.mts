import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { Agent, createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { setTimeout } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import type { Worker } from 'node:worker_threads'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { normalizeOptions, type Options } from '#lib/options.js'
import { XMLHttpRequest } from '#lib/xhr.js'
import { echo, request, send, startServer } from './test-support/xhr.mjs'

let server: Worker
let url: string

beforeAll(async () => {
	;({ server, url } = await startServer())
})

afterAll(async () => {
	await server.terminate()
})

it.each([
	['', 1],
	['warn', 1],
	['enabled', 0],
])('sync policy "%s" emits %i deprecation warning for three sync requests', (syncPolicy, count) => {
	const script = fileURLToPath(new URL('./test-support/sync-warnings.mts', import.meta.url))

	const output = execFileSync(process.execPath, [script, syncPolicy], { encoding: 'utf8' })

	expect(JSON.parse(output)).toEqual(
		Array.from({ length: count }, () => ({ name: 'DeprecationWarning', code: 'XHR_SYNC' })),
	)
})

it('lets the process exit with a request in flight when autoUnref is set', () => {
	const script = fileURLToPath(new URL('./test-support/auto-unref.mts', import.meta.url))

	expect(() => execFileSync(process.execPath, [script, url], { timeout: 5000 })).not.toThrow()
})

it('disabled sync policy rejects send without warnings', () => {
	const warning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {})

	try {
		const xhr = new XMLHttpRequest({ syncPolicy: 'disabled' })
		xhr.open('GET', 'data:,disabled', false)

		expect(() => xhr.send()).toThrow(
			expect.objectContaining({
				name: 'NetworkError',
				message: 'Synchronous requests are disabled by syncPolicy',
			}),
		)
		expect(xhr.readyState).toBe(1)
		expect(warning).not.toHaveBeenCalled()
	} finally {
		warning.mockRestore()
	}
})

describe.each([false, true])('sync=%s', (sync) => {
	it.each(['text', ''])('resolves relative URL "%s" against origin', async (path) => {
		const xhr = await request(path, sync, undefined, { origin: url + '/text' })

		expect(xhr.status).toBe(200)
		expect(xhr.responseURL).toBe(url + '/text')
		expect(xhr.getResponseHeader('content-type')).toBe('text/plain')
		expect(xhr.responseText).toBe('Hello world!')
	})

	it('accepts options that cannot cross the sync worker boundary', async () => {
		const origin = new URL(url + '/text') as unknown as string
		const xhr = await request('text', sync, undefined, { origin, textDecoder: () => 'decoded' })

		expect(xhr.status).toBe(200)
		expect(xhr.responseText).toBe('decoded')
	})
})

it('reuses a caller-supplied async keep-alive agent across repeated requests', async () => {
	const agent = new Agent({ keepAlive: true, keepAliveMsecs: 2000, maxSockets: 1 })
	const xhr = new XMLHttpRequest({ agent })
	const sockets = new Set<number>()

	try {
		for (let index = 0; index < 22; index++) {
			xhr.open('GET', url + '/echo')

			await send(xhr, false)

			expect(xhr.status).toBe(200)
			const response = echo(xhr)
			sockets.add(response.socket)
		}

		expect(sockets.size).toBe(1)
	} finally {
		agent.destroy()
	}
})

it('supports repeated async requests across short server keep-alive timeouts', async () => {
	const keepAliveTimeout = 50
	const keepAliveServer = createServer({ keepAliveTimeout }, (_req, res) => res.end('hello\n'))
	const agent = new Agent({ keepAlive: true, keepAliveMsecs: 2000 })
	const xhr = new XMLHttpRequest({ agent })

	try {
		keepAliveServer.listen(0, '127.0.0.1')
		await once(keepAliveServer, 'listening')
		const serverURL = `http://127.0.0.1:${(keepAliveServer.address() as AddressInfo).port}`

		for (let index = 0; index < 22; index++) {
			await setTimeout(keepAliveTimeout)
			xhr.open('GET', serverURL)

			await send(xhr, false)

			expect(xhr.status).toBe(200)
			expect(xhr.responseText).toBe('hello\n')
		}
	} finally {
		agent.destroy()
		await new Promise<void>((resolve) => keepAliveServer.close(() => resolve()))
	}
})

it.each(['value', 'accessor', 'response accessor'])(
	'ignores prototype pollution through %s',
	(kind) => {
		const keys = ['textDecoder', 'responseText']
		const previous = keys.map((key) => Object.getOwnPropertyDescriptor(Object.prototype, key))
		let text: string
		let normalized: Options

		try {
			Object.defineProperty(Object.prototype, 'textDecoder', {
				configurable: true,
				...(kind === 'value'
					? { value: () => 'Polluted!' }
					: { get: () => () => 'Polluted!', set: () => {} }),
			})

			if (kind === 'response accessor') {
				Object.defineProperty(Object.prototype, 'responseText', {
					configurable: true,
					get: () => 'Polluted!',
					set: () => {},
				})
			}

			normalized = normalizeOptions({})
			const xhr = new XMLHttpRequest({ syncPolicy: 'enabled' })
			xhr.open('GET', 'data:,Hello World', false)

			xhr.send()
			text = xhr.responseText
		} finally {
			for (const [index, key] of keys.entries()) {
				const descriptor = previous[index]

				if (descriptor) {
					Object.defineProperty(Object.prototype, key, descriptor)
				} else {
					Reflect.deleteProperty(Object.prototype, key)
				}
			}
		}

		expect(Object.getPrototypeOf(normalized)).toBeNull()
		expect(normalized.textDecoder).toBeUndefined()
		expect(text).toBe('Hello World')
	},
)

it.each([
	[undefined, Infinity],
	[0, 0],
	[1024, 1024],
	[Infinity, Infinity],
	[-1, Infinity],
	[Number.NaN, Infinity],
	['1024', Infinity],
])('normalizes maxResponseSize %s to %s', (maxResponseSize, expected) => {
	const options = maxResponseSize === undefined ? {} : { maxResponseSize }

	expect(normalizeOptions(options as Options).maxResponseSize).toBe(expected)
})

it.each([
	[undefined, 20],
	[0, 0],
	[5, 5],
	[-1, 20],
	[1.5, 20],
	[Infinity, 20],
	[Number.NaN, 20],
	['5', 20],
])('normalizes maxRedirects %s to %s', (maxRedirects, expected) => {
	const options = maxRedirects === undefined ? {} : { maxRedirects }

	expect(normalizeOptions(options as Options).maxRedirects).toBe(expected)
})

it.each([
	[undefined, 'all'],
	['all', 'all'],
	['no-downgrade', 'no-downgrade'],
	['none', 'none'],
	['unknown', 'all'],
	[false, 'all'],
])('normalizes followRedirects %s to %s', (followRedirects, expected) => {
	const options = followRedirects === undefined ? {} : { followRedirects }

	expect(normalizeOptions(options as Options).followRedirects).toBe(expected)
})
