import { mkdtempSync, openAsBlob, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { Agent } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Worker } from 'node:worker_threads'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { XMLHttpRequest } from '#lib/xhr.js'
import {
	completed,
	echo,
	recordEvents,
	request,
	send,
	startServer,
	thrownName,
} from './test-support/xhr.mjs'

let server: Worker
let url: string
let tlsURL: string

beforeAll(async () => {
	;({ server, url, tlsURL } = await startServer())
})

afterAll(async () => {
	await server.terminate()
})

const jumpingWallClock = () => {
	let now = Date.now()
	return vi.spyOn(Date, 'now').mockImplementation(() => (now += 3_600_000))
}

const liveArrayBufferSize = (): number => {
	if (!globalThis.gc) {
		throw new Error('Tests require node --expose-gc')
	}
	globalThis.gc()
	return process.memoryUsage().arrayBuffers
}

const formWith = (file: Blob): FormData => {
	const form = new FormData()
	form.append('file', file, 'upload.bin')
	return form
}

it('starts with DOM defaults and immutable constants', () => {
	const xhr = new XMLHttpRequest()

	expect([
		xhr.readyState,
		xhr.status,
		xhr.statusText,
		xhr.responseText,
		xhr.response,
		xhr.responseXML,
		xhr.responseURL,
	]).toEqual([0, 0, '', '', '', null, ''])
	for (const [value, key] of [
		'UNSENT',
		'OPENED',
		'HEADERS_RECEIVED',
		'LOADING',
		'DONE',
	].entries()) {
		expect(Reflect.get(XMLHttpRequest, key)).toBe(value)
		expect(Reflect.get(xhr, key)).toBe(value)
	}

	expect(Reflect.set(XMLHttpRequest, 'DONE', 12)).toBe(false)
	expect(Reflect.set(xhr, 'DONE', 12)).toBe(false)
})

it.each([
	[undefined, false],
	[null, false],
	[0, false],
	['', false],
	[1, true],
	['false', true],
])('open() with async %j is asynchronous: %s', async (asyncArgument, isAsync) => {
	const xhr = new XMLHttpRequest({ syncPolicy: 'enabled' })
	xhr.open('GET', 'data:,x', asyncArgument as unknown as boolean)
	const done = completed(xhr)

	xhr.send()

	expect(xhr.readyState === 4).toBe(!isAsync)
	await done
})

it('ignores unknown responseType values, even when the state forbids changes', async () => {
	const xhr = new XMLHttpRequest()
	xhr.responseType = 'json'

	for (const value of ['bogus', 'JSON', ' json', 'moz-chunked-text']) {
		xhr.responseType = value as XMLHttpRequestResponseType
	}
	expect(xhr.responseType).toBe('json')

	xhr.responseType = { toString: () => 'blob' } as unknown as XMLHttpRequestResponseType
	expect(xhr.responseType).toBe('blob')
	expect(() => {
		xhr.responseType = Symbol('json') as unknown as XMLHttpRequestResponseType
	}).toThrow(TypeError)

	xhr.open('GET', 'data:,done')

	await send(xhr, false)

	expect(() => {
		xhr.responseType = 'bogus' as XMLHttpRequestResponseType
	}).not.toThrow()
	expect(() => {
		xhr.responseType = 'text'
	}).toThrow(expect.objectContaining({ name: 'InvalidStateError' }))
	expect(xhr.responseType).toBe('blob')
})

it.each([
	['send() before open()', 'InvalidStateError', (xhr: XMLHttpRequest) => xhr.send()],
	['a forbidden method', 'SecurityError', (xhr: XMLHttpRequest) => xhr.open('TRaCE', url)],
	['an invalid method', 'SyntaxError', (xhr: XMLHttpRequest) => xhr.open('bad method', url)],
	[
		'a relative URL without origin',
		'SyntaxError',
		(xhr: XMLHttpRequest) => xhr.open('GET', 'relative'),
	],
	[
		'an invalid header name',
		'SyntaxError',
		(xhr: XMLHttpRequest) => {
			xhr.open('GET', url)
			xhr.setRequestHeader('bad\nname', 'x')
		},
	],
])('rejects %s with %s', (_, name, act) => {
	expect(() => act(new XMLHttpRequest())).toThrow(expect.objectContaining({ name }))
})

it('ignores forbidden request headers and combines repeated ones', () => {
	const xhr = new XMLHttpRequest()
	xhr.open('GET', url)

	xhr.setRequestHeader('Cookie', 'x=y')
	xhr.setRequestHeader('X-Test', ' first ')
	xhr.setRequestHeader('x-test', 'second')

	expect(xhr.getRequestHeader('cookie')).toBeNull()
	expect(xhr.getRequestHeader('X-TEST')).toBe('first, second')
})

it('strips leading and trailing HTTP whitespace from header values', () => {
	const xhr = new XMLHttpRequest()
	xhr.open('GET', url)

	xhr.setRequestHeader('X-Test', '\r\n\t value \t\r\n')

	expect(xhr.getRequestHeader('x-test')).toBe('value')
	expect(() => xhr.setRequestHeader('X-Test', 'a\r\nb')).toThrow(
		expect.objectContaining({ name: 'SyntaxError' }),
	)
})

it.each([
	['name', 'X-Tëst✓', 'x'],
	['value', 'X-Test', 'caf\u00e9 ✓'],
])('rejects a header %s above U+00FF with TypeError before checking state', (_, name, value) => {
	const xhr = new XMLHttpRequest()

	expect(() => xhr.setRequestHeader(name, value)).toThrow(TypeError)
})

it.each(['TRACK', 'TRACE', 'CONNECT'])('rejects forbidden method %s', (method) => {
	const xhr = new XMLHttpRequest()

	expect(() => xhr.open(method, url)).toThrow(expect.objectContaining({ name: 'SecurityError' }))
})

it.each([false, true])('rejects send() and setRequestHeader() once sent; sync=%s', async (sync) => {
	const xhr = new XMLHttpRequest({ syncPolicy: 'enabled' })
	xhr.open('GET', url + '/text', !sync)
	const done = send(xhr, sync)

	expect(() => xhr.send()).toThrow(expect.objectContaining({ name: 'InvalidStateError' }))
	expect(() => xhr.setRequestHeader('X-Late', '1')).toThrow(
		expect.objectContaining({ name: 'InvalidStateError' }),
	)

	await done

	expect(xhr.status).toBe(200)
	expect(() => xhr.send()).toThrow(expect.objectContaining({ name: 'InvalidStateError' }))
})

describe.each([false, true])('sync=%s', (sync) => {
	it.each([
		['a string', () => 'hello ✓', 'hello ✓', 'text/plain;charset=UTF-8'],
		[
			'a typed array slice',
			() => new Uint8Array([120, 65, 66, 120]).subarray(1, 3),
			'AB',
			undefined,
		],
		[
			'a DataView',
			() => new DataView(new Uint8Array([120, 65, 66, 120]).buffer, 1, 2),
			'AB',
			undefined,
		],
		['an ArrayBuffer', () => new Uint8Array([65, 66]).buffer, 'AB', undefined],
		[
			'URLSearchParams',
			() => new URLSearchParams({ x: 'a b' }),
			'x=a+b',
			'application/x-www-form-urlencoded;charset=UTF-8',
		],
		['a Blob', () => new Blob(['blob'], { type: 'text/custom' }), 'blob', 'text/custom'],
	])('sends %s', async (_, body, expected, type) => {
		const sent = echo(await request(url + '/echo', sync, body()))

		expect(sent.body).toBe(expected)
		expect(sent.headers['content-type']).toBe(type)
	})

	it('sends FormData as multipart with fields and files', async () => {
		const form = new FormData()
		form.append('field', 'value')
		form.append('file', new Blob(['file contents'], { type: 'text/plain' }), 'sample.txt')

		const sent = echo(await request(url + '/echo', sync, form))

		expect(sent.headers['content-type']).toMatch(/^multipart\/form-data; boundary=/)
		expect(sent.body).toContain('name="field"')
		expect(sent.body).toContain('file contents')
		expect(sent.body).toContain('filename="sample.txt"')
	})

	it.each([
		['', 'string', undefined],
		['text', 'string', undefined],
		['json', 'Object', 'InvalidStateError'],
		['arraybuffer', 'ArrayBuffer', 'InvalidStateError'],
		['blob', 'Blob', 'InvalidStateError'],
	] as const)('returns a %j response of kind %s', async (type, kind, responseTextError) => {
		const xhr = new XMLHttpRequest({ syncPolicy: 'enabled' })
		xhr.open('GET', url + '/echo', !sync)
		xhr.responseType = type

		await send(xhr, sync)

		expect(xhr.status).toBe(200)
		expect(kindOf(xhr.response)).toBe(kind)
		expect(thrownName(() => xhr.responseText)).toBe(responseTextError)
		expect(thrownName(() => (xhr.responseType = 'json'))).toBe('InvalidStateError')
	})

	it('returns an empty 204 response', async () => {
		expect((await request(url + '/empty', sync)).status).toBe(204)
	})

	it('decodes compressed data and filters response cookies', async () => {
		expect((await request(url + '/gzip', sync)).responseText).toBe('compressed ✓')

		const xhr = await request(url + '/headers', sync)

		expect(xhr.getResponseHeader('set-cookie')).toBeNull()
		expect(xhr.getAllResponseHeaders()).not.toContain('set-cookie')
		expect(xhr.getAllResponseHeaders()).toMatch(/x-a: a\r\nx-b: b\r\n$/)
	})

	it.each([301, 302, 303, 307, 308])(
		'follows %i redirects with correct method/body',
		async (status) => {
			const xhr = await request(url + `/redirect?status=${status}`, sync, 'payload')

			expect(echo(xhr)).toMatchObject({
				method: status === 307 || status === 308 ? 'POST' : 'GET',
				body: status === 307 || status === 308 ? 'payload' : '',
			})
			expect(xhr.responseURL).toBe(url + '/echo')
		},
	)

	it('strips cross-origin credentials and never stores cookies', async () => {
		const xhr = new XMLHttpRequest({ syncPolicy: 'enabled', disableHeaderCheck: true })
		xhr.open('GET', url + '/cross', !sync)
		xhr.setRequestHeader('Authorization', 'secret')
		xhr.setRequestHeader('Cookie', 'secret')

		await send(xhr, sync)

		expect(echo(xhr).headers['authorization']).toBeUndefined()
		expect(echo(xhr).headers['cookie']).toBeUndefined()

		await request(url + '/headers', sync)

		expect(echo(await request(url + '/echo', sync)).headers['cookie']).toBeUndefined()
	})

	it('uses caller-thread parser/decoder/serializer hooks', async () => {
		const document = { nodeType: 9 } as Document
		let parsed = ''
		const xhr = await request(url + '/xml', sync, undefined, {
			xmlParser: (text) => {
				parsed = text
				return document
			},
		})

		expect(xhr.responseXML).toBe(document)
		expect(parsed).toBe('<root/>')
		expect(
			(await request('data:,raw', sync, undefined, { textDecoder: () => 'custom' })).responseText,
		).toBe('custom')

		const sender = new XMLHttpRequest({
			syncPolicy: 'enabled',
			documentSerializer: () => '<root/>',
		})
		sender.open('POST', url + '/echo', !sync)

		await send(sender, sync, document)

		expect(echo(sender).body).toBe('<root/>')
	})

	it('preserves TLS options', async () => {
		const ca = readFileSync(new URL('./test-support/tls/cert.pem', import.meta.url))

		expect((await request(tlsURL + '/echo', sync, undefined, { ca })).status).toBe(200)
		expect(
			(await request(tlsURL + '/echo', sync, undefined, { rejectUnauthorized: false })).status,
		).toBe(200)
	})
})

it('sync timeout throws without error events, then instance can be reused', () => {
	const xhr = new XMLHttpRequest({ syncPolicy: 'enabled' })
	const events: string[] = []
	for (const type of ['error', 'timeout', 'loadend', 'readystatechange']) {
		xhr.addEventListener(type, () => events.push(type))
	}
	xhr.open('GET', url + '/slow', false)
	events.length = 0
	xhr.timeout = 100

	expect(() => xhr.send()).toThrow(expect.objectContaining({ name: 'TimeoutError' }))
	expect(events).toEqual([])
	expect(xhr.status).toBe(0)

	xhr.timeout = 0
	xhr.open('GET', 'data:,reused', false)

	xhr.send()

	expect(xhr.responseText).toBe('reused')
})

it.each(['/unsafe', '/loop', '/broken'])(
	'sync %s failure throws NetworkError without events',
	(path) => {
		const xhr = new XMLHttpRequest({ syncPolicy: 'enabled', maxRedirects: 1 })
		xhr.open('GET', url + path, false)
		let events = 0
		xhr.onerror = () => events++

		expect(() => xhr.send()).toThrow(expect.objectContaining({ name: 'NetworkError' }))
		expect(events).toBe(0)
		expect([xhr.readyState, xhr.status, xhr.statusText]).toEqual([4, 0, ''])
	},
)

it('rejects custom sync agents clearly', () => {
	const agent = new Agent()
	const xhr = new XMLHttpRequest({ agent, syncPolicy: 'enabled' })
	xhr.open('GET', url, false)

	expect(() => xhr.send()).toThrow('Custom agents are not supported')
	expect(xhr.readyState).toBe(1)

	agent.destroy()
})

it('async timeout emits ordered terminal events and resets response', async () => {
	const xhr = new XMLHttpRequest()
	xhr.open('GET', url + '/slow')
	xhr.timeout = 30
	const events = recordEvents(xhr)

	await send(xhr, false)

	expect(events).toEqual(['loadstart(0,0,false)', 4, 'timeout(0,0,false)', 'loadend(0,0,false)'])
	expect([xhr.status, xhr.statusText, xhr.response]).toEqual([0, '', ''])
})

it.each([true, false])('measures timeout with a monotonic clock (async: %s)', async (async) => {
	const xhr = new XMLHttpRequest({ syncPolicy: 'enabled' })
	xhr.open('GET', url + '/text', async)
	xhr.timeout = 10000
	const done = completed(xhr)
	const wallClock = jumpingWallClock()

	try {
		xhr.send()
		await done
	} finally {
		wallClock.mockRestore()
	}

	expect(xhr.status).toBe(200)
})

it.each([
	['Blob', (file: Blob) => file],
	['FormData', (file: Blob) => formWith(file)],
])('streams %s uploads instead of reading them into memory', async (_type, toBody) => {
	const directory = mkdtempSync(join(tmpdir(), 'xhr-upload-test-'))
	const path = join(directory, 'upload.bin')
	const size = 128 * 1024 * 1024
	writeFileSync(path, new Uint8Array(size))

	try {
		const xhr = new XMLHttpRequest()
		xhr.open('PUT', url + '/storage/streamed-upload')
		const done = completed(xhr)
		const before = liveArrayBufferSize()
		let growth = Infinity
		xhr.upload.onload = () => {
			growth = liveArrayBufferSize() - before
		}

		xhr.send(toBody(await openAsBlob(path)))
		await done

		expect(Number(xhr.responseText)).toBeGreaterThanOrEqual(size)
		expect(growth).toBeLessThan(size / 2)
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
})

it('abort during HEADERS_RECEIVED stops data and emits abort before loadend', async () => {
	const xhr = new XMLHttpRequest()
	xhr.open('GET', url + '/trickle')
	const events = recordEvents(xhr)
	xhr.onreadystatechange = () => {
		if (xhr.readyState === 2) {
			xhr.abort()
		}
	}

	await send(xhr, false)

	expect(events).toEqual(['loadstart(0,0,false)', 2, 4, 'abort(0,0,false)', 'loadend(0,0,false)'])
	expect(xhr.readyState).toBe(0)
})

it.each([
	[
		'in upload loadstart',
		(xhr: XMLHttpRequest) => xhr.upload.addEventListener('loadstart', () => xhr.abort()),
	],
	[
		'while uploading',
		(xhr: XMLHttpRequest) =>
			xhr.addEventListener('loadstart', () => queueMicrotask(() => xhr.abort())),
	],
])('abort %s fires upload abort events before the request abort events', async (_, abort) => {
	const xhr = new XMLHttpRequest()
	const body = new Uint8Array(32 * 1024 * 1024)
	xhr.open('POST', url + '/hang')
	const events = recordEvents(xhr)
	abort(xhr)

	await send(xhr, false, body)

	expect(events).toEqual([
		'loadstart(0,0,false)',
		`upload.loadstart(0,${body.length},true)`,
		4,
		'upload.abort(0,0,false)',
		'upload.loadend(0,0,false)',
		'abort(0,0,false)',
		'loadend(0,0,false)',
	])
	expect(xhr.readyState).toBe(0)
})

it.each([
	['abort()', 'error', ['readystatechange:4', 'error:0', 'loadend:0']],
	['open()', 'error', ['readystatechange:4', 'readystatechange:1', 'error:1', 'loadend:1']],
	['open()', 'abort', ['readystatechange:4', 'readystatechange:1', 'abort:1', 'loadend:1']],
])(
	'%s while DONE after %s still fires the terminal events',
	async (reentrant, failure, expected) => {
		const xhr = new XMLHttpRequest()
		const events: string[] = []
		xhr.open('GET', failure === 'error' ? 'http://127.0.0.1:1/' : url + '/slow')
		for (const type of ['readystatechange', 'error', 'abort', 'load', 'loadend']) {
			xhr.addEventListener(type, () => {
				events.push(`${type}:${xhr.readyState}`)
				if (type === 'readystatechange' && xhr.readyState === 4) {
					if (reentrant === 'abort()') {
						xhr.abort()
					} else {
						xhr.open('GET', url)
					}
				}
			})
		}
		const done = completed(xhr)

		xhr.send()
		if (failure === 'abort') {
			xhr.abort()
		}
		await done

		expect(events).toEqual(expected)
	},
)

it.each(['abort', 'open'] as const)(
	'fires no load or loadend when %s() is called at DONE after a successful response',
	async (call) => {
		const xhr = new XMLHttpRequest()
		const events = recordEvents(xhr)
		const done = new Promise<void>((resolve) => {
			xhr.addEventListener('readystatechange', () => {
				if (xhr.readyState === 4) {
					if (call === 'abort') {
						xhr.abort()
					} else {
						xhr.open('GET', url + '/text')
					}
					resolve()
				}
			})
		})
		xhr.open('GET', url + '/text')
		xhr.send()

		await done
		await new Promise((resolve) => setTimeout(resolve, 50))

		expect(events).not.toContainEqual(expect.stringMatching(/^(load|loadend)\b/))
		expect(events.at(-1)).toBe(call === 'abort' ? 4 : 1)
	},
)

it('reentrant open/send prevents stale request completion', async () => {
	const xhr = new XMLHttpRequest()
	let switched = false
	xhr.onreadystatechange = () => {
		if (xhr.readyState === 2 && !switched) {
			switched = true
			xhr.open('GET', 'data:,new')

			xhr.send()
		}
	}
	xhr.open('GET', url + '/trickle')

	await send(xhr, false)

	expect(xhr.responseText).toBe('new')
})

it.each([
	['bytes', (bytes: Uint8Array<ArrayBuffer>) => bytes],
	['a Blob', (bytes: Uint8Array<ArrayBuffer>) => new Blob([bytes])],
])('reports increasing upload progress while sending %s', async (_, toBody) => {
	const total = 1024 * 1024
	const xhr = new XMLHttpRequest()
	const sent: number[] = []
	xhr.upload.onprogress = (event) => {
		expect(event).toMatchObject({ total, lengthComputable: true })
		sent.push(event.loaded)
	}
	xhr.open('POST', url + '/echo')

	await send(xhr, false, toBody(new Uint8Array(total)))

	expect(sent.length).toBeGreaterThan(2)
	expect(sent).toEqual([...new Set(sent)].sort((a, b) => a - b))
	expect(sent.at(-1)).toBe(total)
})

it('stops upload events when an upload progress listener aborts', async () => {
	const xhr = new XMLHttpRequest()
	xhr.open('POST', url + '/echo')
	const events = recordEvents(xhr)
	xhr.upload.addEventListener('progress', () => xhr.abort(), { once: true })

	await send(xhr, false, new Uint8Array(1024 * 1024))

	expect(events.slice(3)).toEqual([
		4,
		'upload.abort(0,0,false)',
		'upload.loadend(0,0,false)',
		'abort(0,0,false)',
		'loadend(0,0,false)',
	])
})

it('reports upload progress before upload load/loadend', async () => {
	let progress: Event | undefined
	const xhr = new XMLHttpRequest()
	const events: string[] = []
	for (const type of ['loadstart', 'progress', 'load', 'loadend']) {
		xhr.upload.addEventListener(type, (event) => {
			events.push(type)
			if (type === 'progress') {
				progress = event
			}
		})
	}
	xhr.open('POST', url + '/echo')

	await send(xhr, false, 'payload')

	expect(events).toEqual(['loadstart', 'progress', 'load', 'loadend'])
	expect(progress).toMatchObject({ loaded: 7, total: 7, lengthComputable: true })
})

it.each([
	['a string', () => 'café ✓', 9],
	['a Blob', () => new Blob(['blob']), 4],
	['FormData', () => formWith(new Blob(['x'])), null],
])('fires upload loadstart with the request body length for %s', async (_, body, length) => {
	const xhr = new XMLHttpRequest()
	let loadstart: ProgressEvent | undefined
	xhr.upload.onloadstart = (event) => {
		loadstart = event
	}
	xhr.open('POST', url + '/echo')

	await send(xhr, false, body())

	const sent = Number(echo(xhr).headers['content-length'])
	expect(sent).toBe(length ?? sent)
	expect(loadstart).toMatchObject({ loaded: 0, total: sent, lengthComputable: true })
})

it('fires no upload events for a data: URL, which never transmits the body', async () => {
	const xhr = new XMLHttpRequest()
	const events: string[] = []
	for (const type of ['loadstart', 'progress', 'load', 'error', 'abort', 'loadend']) {
		xhr.upload.addEventListener(type, () => events.push(`upload.${type}`))
	}
	for (const type of ['loadstart', 'load', 'error', 'abort', 'loadend']) {
		xhr.addEventListener(type, () => events.push(type))
	}
	xhr.open('POST', 'data:,hello')

	await send(xhr, false, 'abc')

	expect(xhr.responseText).toBe('hello')
	expect(events).toEqual(['loadstart', 'load', 'loadend'])
})

it('ends an incomplete upload without upload events when the server responds early', async () => {
	const xhr = new XMLHttpRequest()
	const events: string[] = []
	for (const type of ['loadstart', 'progress', 'load', 'error', 'loadend']) {
		xhr.upload.addEventListener(type, () => events.push(type))
	}
	xhr.open('POST', url + '/early-response')

	await send(xhr, false, Buffer.alloc(32 * 1024 * 1024))

	expect(xhr.status).toBe(413)
	expect(events.filter((type) => type !== 'progress')).toEqual(['loadstart'])
})

it('reports every upload as done when the server answers the complete body at once', async () => {
	const outcomes = await Promise.all(
		Array.from({ length: 100 }, async () => {
			const xhr = new XMLHttpRequest()
			const events: string[] = []
			for (const type of ['load', 'error', 'loadend']) {
				xhr.upload.addEventListener(type, () => events.push(type))
			}
			xhr.open('POST', url + '/echo')

			await send(xhr, false, Buffer.alloc(70_000))

			return events.join()
		}),
	)

	expect(new Set(outcomes)).toEqual(new Set(['load,loadend']))
})

it.each([
	['deleted', (path: string) => rmSync(path)],
	['changed', (path: string) => writeFileSync(path, 'other')],
])('fails when the file behind a Blob body was %s', async (_, change) => {
	const directory = mkdtempSync(join(tmpdir(), 'xhr-blob-test-'))
	try {
		const path = join(directory, 'body')
		writeFileSync(path, Buffer.alloc(100_000))
		const body = await openAsBlob(path)
		change(path)
		const xhr = new XMLHttpRequest()
		const events = recordEvents(xhr)
		xhr.open('POST', url + '/echo')

		await send(xhr, false, body)

		expect(events.slice(-2)).toEqual(['error(0,0,false)', 'loadend(0,0,false)'])
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
})

it('fires loadend after a load listener reopens the request', async () => {
	const xhr = new XMLHttpRequest()
	const events = recordEvents(xhr)
	xhr.addEventListener('load', () => xhr.open('GET', url + '/text'), { once: true })
	xhr.open('GET', url + '/text')

	await send(xhr, false)

	expect(events.slice(-3).map((event) => String(event).replace(/\(.*/, ''))).toEqual([
		'load',
		'1',
		'loadend',
	])
})

it('converts the body before checking the state, as Web IDL requires', async () => {
	const xhr = new XMLHttpRequest()
	xhr.open('POST', url + '/hang')
	const body = {
		toString: () => {
			xhr.open('POST', url + '/echo')
			return 'converted'
		},
	}

	await send(xhr, false, body as unknown as string)

	expect(echo(xhr).body).toBe('converted')

	xhr.open('POST', url + '/echo')
	const reentrantBody = { toString: () => (xhr.send('first'), 'second') }

	expect(() => xhr.send(reentrantBody as unknown as string)).toThrow(
		expect.objectContaining({ name: 'InvalidStateError' }),
	)
	xhr.abort()
})

it.each([
	['a SharedArrayBuffer', new SharedArrayBuffer(3)],
	['a view of one', new Uint8Array(new SharedArrayBuffer(3))],
])('refuses %s as body', (_, body) => {
	const xhr = new XMLHttpRequest()
	xhr.open('POST', url + '/echo')

	expect(() => xhr.send(body as unknown as string)).toThrow(TypeError)
})

it('emits progress per chunk and a final progress before DONE, then load and loadend', async () => {
	const xhr = new XMLHttpRequest()
	xhr.open('GET', url + '/trickle')
	const events = recordEvents(xhr)

	await send(xhr, false)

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

it('sync success emits only terminal state and load events before send returns', () => {
	const xhr = new XMLHttpRequest({ syncPolicy: 'enabled' })
	const events: string[] = []
	xhr.open('GET', url + '/trickle', false)
	for (const type of ['loadstart', 'progress', 'readystatechange', 'load', 'loadend']) {
		xhr.addEventListener(type, () => events.push(`${type}:${xhr.readyState}`))
	}

	xhr.send()

	expect(events).toEqual(['readystatechange:4', 'load:4', 'loadend:4'])
	expect(xhr.responseText).toBe('a€bc')
})

it('uses full unsigned timeout range without Node timer overflow', async () => {
	const xhr = new XMLHttpRequest()
	xhr.timeout = 0xffffffff
	xhr.open('GET', url + '/trickle')

	await send(xhr, false)

	expect(xhr.status).toBe(200)
})

it('changing timeout measures elapsed time from send, disabling timeout permits completion', async () => {
	const xhr = new XMLHttpRequest()
	xhr.open('GET', url + '/slow')
	xhr.timeout = 10
	const done = completed(xhr)

	xhr.send()
	xhr.timeout = 0
	await done

	expect(xhr.status).toBe(200)

	xhr.open('GET', url + '/slow')
	const next = completed(xhr)

	xhr.send()
	await new Promise((resolve) => setTimeout(resolve, 30))

	xhr.timeout = 10
	await next

	expect(xhr.status).toBe(0)
})

it('sync rejects untrusted TLS certificates', () => {
	const xhr = new XMLHttpRequest({ syncPolicy: 'enabled' })
	xhr.open('GET', tlsURL, false)

	expect(() => xhr.send()).toThrow(expect.objectContaining({ name: 'NetworkError' }))
})

it('preserves same-origin Basic auth through redirects', async () => {
	const xhr = new XMLHttpRequest({ syncPolicy: 'enabled' })
	xhr.open('GET', url + '/redirect', false, 'user', 'password')

	xhr.send()

	expect(echo(xhr).headers['authorization']).toBe(
		`Basic ${Buffer.from('user:password').toString('base64')}`,
	)
	expect(xhr.responseURL).toBe(withCredentials(url + '/echo'))
})

it.each([false, true])(
	'keeps URL credentials but not the fragment in responseURL; sync=%s',
	async (sync) => {
		const xhr = await request(withCredentials(url + '/text#fragment'), sync)

		expect(xhr.status).toBe(200)
		expect(xhr.responseURL).toBe(withCredentials(url + '/text'))
	},
)

it.each([false, true])(
	'preserves Basic auth on absolute same-origin redirects; sync=%s',
	async (sync) => {
		const xhr = new XMLHttpRequest({ syncPolicy: 'enabled' })
		xhr.open(
			'GET',
			url + '/redirect?to=' + encodeURIComponent(url + '/echo'),
			!sync,
			'user',
			'password',
		)

		await send(xhr, sync)

		expect(echo(xhr).headers['authorization']).toBe(
			`Basic ${Buffer.from('user:password').toString('base64')}`,
		)
		expect(xhr.responseURL).toBe(withCredentials(url + '/echo'))
	},
)

it.each([false, true])('string/Document headers match UTF-8 encoding; sync=%s', async (sync) => {
	const xhr = new XMLHttpRequest({
		syncPolicy: 'enabled',
		documentSerializer: () => '<root>é</root>',
	})

	for (const body of ['é', { nodeType: 9 } as Document]) {
		xhr.open('POST', url + '/echo', !sync)
		xhr.setRequestHeader('Content-Type', 'text/custom; charset="iso-8859-1"')

		await send(xhr, sync, body)

		expect(echo(xhr).headers['content-type']).toBe('text/custom;charset=UTF-8')
		expect(echo(xhr).body).toContain('é')
	}
})

const withCredentials = (href: string): string => {
	const result = new URL(href)
	result.username = 'user'
	result.password = 'password'

	return result.href
}

const kindOf = (value: unknown): string =>
	typeof value === 'object' && value !== null ? value.constructor.name : typeof value
