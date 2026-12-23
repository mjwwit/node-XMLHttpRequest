import { subscribe, unsubscribe } from 'node:diagnostics_channel'
import { once } from 'node:events'
import {
	createServer,
	globalAgent,
	type IncomingMessage,
	type RequestListener,
	type ServerResponse,
} from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import { afterEach, expect, it, vi } from 'vitest'
import { XMLHttpRequest } from '#lib/xhr.js'
import { eventTypes, expectNetworkError, recordEvents, send } from './test-support/xhr.mjs'

const cleanups: (() => void)[] = []

afterEach(() => {
	for (const cleanup of cleanups.splice(0)) {
		cleanup()
	}
})

const listen = async (handler: RequestListener): Promise<string> => {
	const server = createServer(handler).listen(0, '127.0.0.1')
	cleanups.push(() => {
		server.closeAllConnections()
		server.close()
	})
	await once(server, 'listening')

	return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

const receivedBy = async (
	prepare: (xhr: XMLHttpRequest, url: string) => void,
	body?: string,
): Promise<IncomingMessage> => {
	let received: IncomingMessage | undefined
	const url = await listen((req, res) => {
		received = req
		res.end()
	})
	const xhr = new XMLHttpRequest({ disableHeaderCheck: true })
	prepare(xhr, url)

	await send(xhr, false, body)

	expect(xhr.status).toBe(200)
	return received as IncomingMessage
}

/** Sends each chunk only once `xhr` has reported the previous one, so chunks never arrive together. */
const respondInSteps = async (
	res: ServerResponse,
	xhr: XMLHttpRequest,
	chunks: Buffer[],
): Promise<void> => {
	res.writeHead(200, { 'content-length': Buffer.concat(chunks).length })
	for (const chunk of chunks) {
		res.write(chunk)
		await once(xhr, 'progress')
	}
	res.end()
}

it('reports LOADING and progress per chunk, retaining split UTF-8, and a final progress before DONE', async () => {
	const xhr = new XMLHttpRequest()
	const chunks = ['61e2', '82ac', '6263'].map((hex) => Buffer.from(hex, 'hex'))
	const url = await listen((_req, res) => void respondInSteps(res, xhr, chunks))
	xhr.open('GET', url)
	const events = recordEvents(xhr)

	await send(xhr, false)

	expect(xhr.responseText).toBe('a€bc')
	expect(events).toEqual([
		'loadstart(0,0,false)',
		2,
		3,
		'progress(2,6,true)',
		3,
		'progress(4,6,true)',
		3,
		'progress(6,6,true)',
		'progress(6,6,true)',
		4,
		'load(6,6,true)',
		'loadend(6,6,true)',
	])
})

it('sends header names in the case first used', async () => {
	const { rawHeaders } = await receivedBy((xhr, url) => {
		xhr.open('POST', url)
		xhr.setRequestHeader('THIS-IS-A-Test', '1')
		xhr.setRequestHeader('this-is-a-test', '2')
		xhr.setRequestHeader('content-TYPE', 'x/x')
	}, 'body')

	expect(rawHeaders.join('\n')).toContain('THIS-IS-A-Test\n1, 2\n')
	expect(rawHeaders.join('\n')).toContain('content-TYPE\nx/x')
	expect(rawHeaders.filter((name) => /^content-type$/i.test(name))).toHaveLength(1)
})

it.each([
	['100%', 'p', '100%:p'],
	['a%FFb', 'é:%', 'a\u00FFb:Ã©:%'],
	['user', '', 'user:'],
])('sends credentials %s and %s as basic authorization', async (username, password, expected) => {
	const { headers } = await receivedBy((xhr, url) => xhr.open('GET', url, true, username, password))

	const [scheme, encoded = ''] = (headers.authorization ?? '').split(' ')

	expect(scheme).toBe('Basic')
	expect(Buffer.from(encoded, 'base64').toString('latin1')).toBe(expected)
})

it('prefers an Authorization header over the URL credentials', async () => {
	const { headers } = await receivedBy((xhr, url) => {
		xhr.open('GET', url, true, 'user', 'password')
		xhr.setRequestHeader('Authorization', 'Bearer token')
	})

	expect(headers.authorization).toBe('Bearer token')
})

it('keeps an empty Content-Type and empty values of repeated headers', async () => {
	const { rawHeaders } = await receivedBy((xhr, url) => {
		xhr.open('POST', url)
		xhr.setRequestHeader('Content-Type', '')
		xhr.setRequestHeader('X-Empty', '')
		xhr.setRequestHeader('X-Test', '')
		xhr.setRequestHeader('X-Test', 'b')
		xhr.setRequestHeader('X-Test', '')
	}, 'body')
	const valueOf = (name: string): string | undefined => rawHeaders[rawHeaders.indexOf(name) + 1]

	expect(valueOf('Content-Type')).toBe('')
	expect(valueOf('X-Empty')).toBe('')
	expect(valueOf('X-Test')).toBe(', b,')
})

it('fails the request when the response cannot be allocated', async () => {
	const size = 12_345
	const url = await listen((_req, res) => res.end(Buffer.alloc(size)))
	const allocate = Buffer.alloc.bind(Buffer)
	const failure = new RangeError('Array buffer allocation failed')
	const spy = vi.spyOn(Buffer, 'alloc').mockImplementation((length, ...rest) => {
		if (length === size && new Error().stack?.includes('joinChunks')) {
			throw failure
		}
		return allocate(length, ...rest)
	})
	cleanups.push(() => spy.mockRestore())
	const xhr = new XMLHttpRequest()
	xhr.open('GET', url)

	await expectNetworkError(xhr, false)
})

const collectErrors = (listener?: (xhr: XMLHttpRequest) => void): unknown[] => {
	const messages: unknown[] = []
	const onMessage = (message: unknown): void => {
		messages.push(message)
		listener?.((message as { xhr: XMLHttpRequest }).xhr)
	}
	subscribe('xmlhttprequest-ssl:error', onMessage)
	cleanups.push(() => unsubscribe('xmlhttprequest-ssl:error', onMessage))

	return messages
}

it('publishes the reason of a network error before the error event, without credentials', async () => {
	const messages = collectErrors()
	const xhr = new XMLHttpRequest()
	let publishedBeforeEvent = false
	xhr.onerror = () => (publishedBeforeEvent = messages.length === 1)
	xhr.open('GET', 'http://user:secret@127.0.0.1:1/path')

	await send(xhr, false)

	expect(publishedBeforeEvent).toBe(true)
	expect(messages).toEqual([
		{
			xhr,
			method: 'GET',
			url: 'http://127.0.0.1:1/path',
			error: expect.objectContaining({ code: 'ECONNREFUSED' }),
		},
	])
})

it('publishes nothing for successful, aborted and timed out requests', async () => {
	const messages = collectErrors()
	const url = await listen((req, res) => {
		if (req.url === '/ok') {
			res.end()
		}
	})
	const successful = new XMLHttpRequest()
	successful.open('GET', url + '/ok')
	await send(successful, false)
	const timedOut = new XMLHttpRequest()
	timedOut.open('GET', url)
	timedOut.timeout = 50
	await send(timedOut, false)
	const aborted = new XMLHttpRequest()
	aborted.open('GET', url)
	aborted.send()
	aborted.abort()

	expect(messages).toEqual([])
})

it('fires no error event when a subscriber aborts the failed request', async () => {
	collectErrors((xhr) => xhr.abort())
	const xhr = new XMLHttpRequest()
	const events: string[] = []
	for (const type of ['abort', 'error', 'loadend']) {
		xhr.addEventListener(type, () => events.push(type))
	}
	xhr.open('GET', 'http://127.0.0.1:1/')

	await send(xhr, false)

	expect(events).toEqual(['abort', 'loadend'])
})

it('ignores Content-Length and Transfer-Encoding even with disableHeaderCheck', async () => {
	const { headers } = await receivedBy((xhr, url) => {
		xhr.open('POST', url)
		xhr.setRequestHeader('Content-Length', '30')
		xhr.setRequestHeader('Transfer-Encoding', 'chunked')
	}, 'body')

	expect(headers['content-length']).toBe('4')
	expect(headers['transfer-encoding']).toBeUndefined()

	const bodyless = await receivedBy((xhr, url) => {
		xhr.open('GET', url)
		xhr.setRequestHeader('Content-Length', '30')
	})

	expect(bodyless.headers['content-length']).toBeUndefined()
})

it('stops reading the body of a redirect that is too large to drain', async () => {
	let sent = 0
	let redirectClosed = false
	const url = await listen((req, res) => {
		if (req.url === '/final') {
			setTimeout(() => res.end('done'), 200)
			return
		}
		res.on('close', () => (redirectClosed = true))
		res.writeHead(302, { location: '/final' })
		const chunk = Buffer.alloc(64 * 1024)
		const write = (): void => {
			while (!res.destroyed && sent < 100_000_000) {
				sent += chunk.length
				if (!res.write(chunk)) {
					res.once('drain', write)
					return
				}
			}
		}
		write()
	})
	const xhr = new XMLHttpRequest({ maxResponseSize: 1000 })
	xhr.open('GET', url)

	await send(xhr, false)

	expect(xhr.responseText).toBe('done')
	expect(redirectClosed).toBe(true)
	expect(sent).toBeLessThan(50_000_000)
})

it('stops the first upload when it is redirected before it is complete', async () => {
	const body = Buffer.alloc(8 * 1024 * 1024)
	let firstReceived = 0
	let secondReceived = 0
	const url = await listen((req, res) => {
		if (req.url === '/final') {
			req.on('data', (chunk: Buffer) => (secondReceived += chunk.length))
			req.on('end', () => res.end('done'))
			return
		}
		res.writeHead(307, { location: '/final' })
		res.flushHeaders()
		req.on('data', (chunk: Buffer) => (firstReceived += chunk.length))
		req.on('error', () => {})
	})
	const xhr = new XMLHttpRequest()
	const events: string[] = []
	for (const type of ['load', 'error', 'loadend']) {
		xhr.upload.addEventListener(type, () => events.push(`${type} ${secondReceived > 0}`))
	}
	xhr.open('POST', url)

	await send(xhr, false, body)

	expect(xhr.responseText).toBe('done')
	expect(secondReceived).toBe(body.length)
	expect(firstReceived).toBeLessThan(body.length)
	expect(events).toEqual(['load true', 'loadend true'])
})

it.each([
	['HEAD', 200],
	['GET', 204],
	['GET', 205],
	['GET', 304],
])('has no document or body for %s with status %i', async (method, status) => {
	const url = await listen((_req, res) => {
		res.writeHead(status, { 'content-type': 'text/xml' })
		res.end()
	})
	const xmlParser = vi.fn<() => Document>(() => ({}) as Document)
	const xhr = new XMLHttpRequest({ xmlParser })
	xhr.open(method, url)

	await send(xhr, false)

	expect(xhr.status).toBe(status)
	expect(xhr.responseXML).toBeNull()
	expect(xmlParser).not.toHaveBeenCalled()
})

it.runIf(process.platform === 'linux')('limits files that report a size of 0', async () => {
	const xhr = new XMLHttpRequest({ allowFileSystemResources: true, maxResponseSize: 10 })
	xhr.open('GET', 'file:///proc/cpuinfo')

	await expectNetworkError(xhr, false)
})

const reset = (socket: Socket): void => void socket.resetAndDestroy()
const close = (socket: Socket): void => void socket.destroy()

/** Drops a connection when a second request arrives on it, like a server whose keep-alive timeout has just expired. */
const listenDroppingReusedConnections = async (
	drop: (socket: Socket) => void,
): Promise<{ url: string; received: string[]; bodies: number[] }> => {
	const received: string[] = []
	const bodies: number[] = []
	const used = new WeakSet<Socket>()
	const url = await listen((req, res) => {
		received.push(`${req.method} ${req.url}`)
		if (used.has(req.socket)) {
			drop(req.socket)
			return
		}

		used.add(req.socket)
		let size = 0
		req.on('data', (chunk: Buffer) => (size += chunk.length))
		req.on('end', () => {
			bodies.push(size)
			res.end('ok')
		})
	})

	return { url, received, bodies }
}

const openIdleConnections = async (url: string, count: number): Promise<void> => {
	const requests = Array.from({ length: count }, async () => {
		const xhr = new XMLHttpRequest()
		xhr.open('GET', `${url}/first`)
		await send(xhr, false)
	})
	await Promise.all(requests)

	const { hostname: host, port } = new URL(url)
	const name = globalAgent.getName({ host, port: Number(port) })
	await vi.waitFor(() => expect(globalAgent.freeSockets[name]).toHaveLength(count))
}

it.each([
	['GET', 'resets', reset],
	['GET', 'closes', close],
	['HEAD', 'resets', reset],
	['OPTIONS', 'resets', reset],
	['PUT', 'resets', reset],
	['DELETE', 'resets', reset],
])('retries %s when the server %s a reused connection', async (method, _, drop) => {
	const { url, received } = await listenDroppingReusedConnections(drop)
	await openIdleConnections(url, 1)
	const xhr = new XMLHttpRequest()
	const events = recordEvents(xhr)
	xhr.open(method, `${url}/second`)

	await send(xhr, false)

	expect(received).toEqual(['GET /first', `${method} /second`, `${method} /second`])
	expect(xhr.status).toBe(200)
	expect(eventTypes(events)).toMatch(/^1 loadstart 2 (3 progress )?progress 4 load loadend$/)
})

it('retries until it gets a new connection when several idle connections are dropped', async () => {
	const { url, received } = await listenDroppingReusedConnections(reset)
	await openIdleConnections(url, 3)
	const xhr = new XMLHttpRequest()
	xhr.open('GET', `${url}/second`)

	await send(xhr, false)

	expect(xhr.responseText).toBe('ok')
	expect(received.filter((request) => request === 'GET /second')).toHaveLength(4)
})

it('sends the whole body again when it retries an upload', async () => {
	const body = Buffer.alloc(8 * 1024 * 1024)
	const { url, bodies } = await listenDroppingReusedConnections(reset)
	await openIdleConnections(url, 1)
	const xhr = new XMLHttpRequest()
	const loaded: number[] = []
	const events: string[] = []
	xhr.upload.addEventListener('progress', (event) => loaded.push(event.loaded))
	for (const type of ['loadstart', 'load', 'error', 'loadend']) {
		xhr.upload.addEventListener(type, () => events.push(type))
	}
	xhr.open('PUT', `${url}/second`)

	await send(xhr, false, body)

	expect(xhr.responseText).toBe('ok')
	expect(bodies).toEqual([0, body.length])
	expect(events).toEqual(['loadstart', 'load', 'loadend'])
	expect(loaded).toEqual(loaded.toSorted((a, b) => a - b))
})

it.each(['POST', 'PATCH'])(
	'does not repeat %s, which the server may have handled already',
	async (method) => {
		const { url, received } = await listenDroppingReusedConnections(reset)
		await openIdleConnections(url, 1)
		const xhr = new XMLHttpRequest()
		xhr.open(method, `${url}/second`)

		await expectNetworkError(xhr, false)

		expect(received).toEqual(['GET /first', `${method} /second`])
	},
)

it('does not retry when the server resets a new connection', async () => {
	let requests = 0
	const url = await listen((req) => {
		requests++
		req.socket.resetAndDestroy()
	})
	const xhr = new XMLHttpRequest()
	xhr.open('GET', url)

	await expectNetworkError(xhr, false)

	expect(requests).toBe(1)
})

it('does not retry when a reused connection is lost during the response', async () => {
	let requests = 0
	const url = await listen((req, res) => {
		requests++
		if (req.url === '/first') {
			res.end('ok')
			return
		}
		res.writeHead(200, { 'content-length': '10' })
		res.write('part', () => req.socket.destroy())
	})
	await openIdleConnections(url, 1)
	const xhr = new XMLHttpRequest()
	xhr.open('GET', `${url}/second`)

	await expectNetworkError(xhr, false)

	expect(requests).toBe(2)
})

it('does not retry a request that is aborted on a reused connection', async () => {
	const paths: (string | undefined)[] = []
	const xhr = new XMLHttpRequest()
	const url = await listen((req, res) => {
		paths.push(req.url)
		if (req.url === '/second') {
			xhr.abort()
			return
		}
		res.end('ok')
	})
	await openIdleConnections(url, 1)
	xhr.open('GET', `${url}/second`)
	await send(xhr, false)
	const next = new XMLHttpRequest()
	next.open('GET', `${url}/third`)

	await send(next, false)

	expect(paths).toEqual(['/first', '/second', '/third'])
})
