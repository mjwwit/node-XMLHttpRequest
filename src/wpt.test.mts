import { once } from 'node:events'
import { setImmediate } from 'node:timers/promises'
import { Worker } from 'node:worker_threads'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ProgressEvent } from '#lib/events.js'
import { XMLHttpRequest } from '#lib/xhr.js'
import {
	completed,
	echo,
	recordEvents,
	send,
	startServer,
	thrownName,
	type TestServer,
} from './test-support/xhr.mjs'

// Adapted from web-platform-tests/xhr; source map and BSD license: src/wpt.test.md.
let server: TestServer
let url: string
let methodServer: Worker
let methodURL: string

beforeAll(async () => {
	server = await startServer()
	url = server.url
	methodServer = new Worker(new URL('./test-support/method-server.mts', import.meta.url))
	;[{ http: methodURL }] = (await once(methodServer, 'message')) as [{ http: string }]
})

afterAll(async () => {
	await server.server.terminate()
	await methodServer.terminate()
})

const becomesGetAfter = (code: number, method: string): boolean =>
	(method === 'POST' && (code === 301 || code === 302)) ||
	(code === 303 && method !== 'GET' && method !== 'HEAD')

const largeBody = (): Uint8Array<ArrayBuffer> => new Uint8Array(32 * 1024 * 1024)

const statusURL = (query: Record<string, string>): string =>
	`${url}/status?${Object.entries(query)
		.map(([name, value]) => `${name}=${value}`)
		.join('&')}`

it.each([0, 1])('WPT abort during state %i emits no readystatechange', (state) => {
	const xhr = new XMLHttpRequest()
	if (state === 1) {
		xhr.open('GET', url)
	}
	let events = 0
	xhr.onreadystatechange = () => events++

	xhr.abort()

	expect([xhr.readyState, xhr.status, xhr.statusText, events]).toEqual([state, 0, '', 0])
})

describe('abort-during-done', () => {
	const stateOf = (xhr: XMLHttpRequest): unknown[] => [
		xhr.readyState,
		xhr.status,
		xhr.statusText,
		xhr.responseXML,
		xhr.getAllResponseHeaders(),
	]
	const reset = [0, 0, '', null, '']

	it('resets a completed sync request', () => {
		const xhr = new XMLHttpRequest({ syncPolicy: 'enabled' })
		const states: number[] = []
		xhr.onreadystatechange = () => states.push(xhr.readyState)
		xhr.open('GET', url + '/xml', false)

		xhr.send(null)

		expect([xhr.readyState, xhr.status, xhr.statusText]).toEqual([4, 200, 'OK'])

		xhr.abort()

		expect(stateOf(xhr)).toEqual(reset)
		expect(states).toEqual([1, 4])
	})

	it('resets an async request aborted in its DONE readystatechange', async () => {
		const xhr = new XMLHttpRequest()
		const states: number[] = []
		const atDone: unknown[] = []
		const aborted = new Promise<void>((resolve) => {
			xhr.onreadystatechange = () => {
				states.push(xhr.readyState)
				if (xhr.readyState === 4) {
					atDone.push(xhr.status)
					xhr.abort()
					atDone.push(stateOf(xhr))
					resolve()
				}
			}
		})
		xhr.open('GET', url + '/xml')

		xhr.send(null)
		await aborted
		await setImmediate()

		expect(atDone).toEqual([200, reset])
		expect(states).toEqual([1, 2, 3, 4])
	})
})

describe('abort-during-loading', () => {
	it('fires DONE, abort and loadend, then resets to UNSENT', async () => {
		const xhr = new XMLHttpRequest()
		const events = recordEvents(xhr)
		let afterAbort: unknown[] = []
		let atLoadend: unknown[] = []
		xhr.onreadystatechange = () => {
			if (xhr.readyState === 3) {
				xhr.abort()
				afterAbort = [xhr.readyState, xhr.status, xhr.getAllResponseHeaders()]
			}
		}
		xhr.onloadend = () => {
			atLoadend = [xhr.readyState, xhr.status, xhr.statusText]
		}
		xhr.open('GET', url + '/trickle')

		await send(xhr, false)

		expect(afterAbort).toEqual([0, 0, ''])
		expect(atLoadend).toEqual([4, 0, ''])

		expect(events).toEqual([
			1,
			'loadstart(0,0,false)',
			2,
			3,
			4,
			'abort(0,0,false)',
			'loadend(0,0,false)',
		])
	})
})

describe('abort-event-order', () => {
	it('aborts in loadstart before the upload starts', async () => {
		const xhr = new XMLHttpRequest()
		const events = recordEvents(xhr)
		xhr.addEventListener('loadstart', () => xhr.abort())
		xhr.open('POST', url + '/echo')

		xhr.send('Test Message')
		await setImmediate()

		expect(events).toEqual([
			1,
			'loadstart(0,0,false)',
			4,
			'upload.abort(0,0,false)',
			'upload.loadend(0,0,false)',
			'abort(0,0,false)',
			'loadend(0,0,false)',
		])
		expect(xhr.readyState).toBe(0)
	})
})

describe('event-error-order', () => {
	it('fires upload error events before the request error events', async () => {
		const xhr = new XMLHttpRequest()
		const events = recordEvents(xhr)
		xhr.open('POST', 'http://127.0.0.1:1/')

		await send(xhr, false, 'Test Message')

		expect(events).toEqual([
			1,
			'loadstart(0,0,false)',
			'upload.loadstart(0,12,true)',
			4,
			'upload.error(0,0,false)',
			'upload.loadend(0,0,false)',
			'error(0,0,false)',
			'loadend(0,0,false)',
		])
	})
})

describe('event-timeout-order', () => {
	it('fires upload timeout events before the request timeout events', async () => {
		const xhr = new XMLHttpRequest()
		const events = recordEvents(xhr)
		xhr.timeout = 50
		xhr.open('POST', url + '/hang')

		await send(xhr, false, largeBody())

		expect(events.filter((event) => !String(event).startsWith('upload.progress'))).toEqual([
			1,
			'loadstart(0,0,false)',
			`upload.loadstart(0,${largeBody().length},true)`,
			4,
			'upload.timeout(0,0,false)',
			'upload.loadend(0,0,false)',
			'timeout(0,0,false)',
			'loadend(0,0,false)',
		])
	})
})

describe('event-loadstart-upload', () => {
	it('fires upload loadstart with the body length', async () => {
		const xhr = new XMLHttpRequest()
		let loadstart: Event | undefined
		xhr.upload.onloadstart = (event) => {
			loadstart = event
		}
		xhr.open('POST', url + '/echo')

		await send(xhr, false, 'foo=bar')

		expect(loadstart).toBeInstanceOf(ProgressEvent)
		expect(loadstart).toMatchObject({ type: 'loadstart', loaded: 0, total: 7 })
	})
})

describe('event-upload-progress', () => {
	const targets = [
		['directly', () => url + '/echo'],
		['through a 307 redirect', () => `${url}/redirect?status=307&to=/echo`],
	] as const

	it.each(targets)('fires upload progress when registered on time, %s', async (_, target) => {
		const xhr = new XMLHttpRequest()
		const data = 'On time: ' + target()
		let progress: ProgressEvent | undefined
		xhr.upload.onprogress = (event) => {
			progress ??= event
		}
		xhr.open('POST', target())

		await send(xhr, false, data)

		expect(progress).toMatchObject({ lengthComputable: true, total: data.length })
	})

	it.each(targets)('fires no upload events registered after send(), %s', async (_, target) => {
		const xhr = new XMLHttpRequest()
		const upload: string[] = []
		xhr.open('POST', target())
		const done = completed(xhr)

		xhr.send('Too late: ' + target())
		for (const type of ['loadstart', 'progress', 'load', 'loadend']) {
			xhr.upload.addEventListener(type, () => upload.push(type))
		}
		await done

		expect(xhr.status).toBe(200)
		expect(upload).toEqual([])
	})
})

describe('getallresponseheaders', () => {
	it.each([
		['headers', 'also-here: Mr. PB\r\newok: lego\r\nfoo-test: 1, 2\r\n__custom: token\r\n'],
		['header-content-length', 'content-length: 0\r\n'],
		['headers-double-empty', 'double-trouble: , \r\n'],
		['headers-basic', 'foo-test: 1, 2, 3\r\n'],
		['headers-www-authenticate', 'www-authenticate: 1, 2, 3, 4\r\n'],
	])('combines and sorts %s.asis', async (name, expected) => {
		const xhr = new XMLHttpRequest()
		xhr.open('GET', `${server.rawURL}/${name}`)

		await send(xhr, false)

		expect(xhr.getAllResponseHeaders()).toBe(expected)
	})

	it.each(['headers-some-are-empty', 'header-content-length-twice'])(
		"fails %s.asis, which Node's HTTP parser rejects",
		async (name) => {
			const xhr = new XMLHttpRequest()
			xhr.open('GET', `${server.rawURL}/${name}`)

			await send(xhr, false)

			expect([xhr.status, xhr.getAllResponseHeaders()]).toEqual([0, ''])
		},
	)

	it('does not return the previous response headers after reuse', async () => {
		const xhr = new XMLHttpRequest()

		for (const [name, expected] of [
			['headers-basic', 'foo-test: 1, 2, 3\r\n'],
			['headers-www-authenticate', 'www-authenticate: 1, 2, 3, 4\r\n'],
		] as const) {
			xhr.open('GET', `${server.rawURL}/${name}`)

			await send(xhr, false)

			expect(xhr.getAllResponseHeaders()).toBe(expected)
		}
	})

	it('excludes the status line', async () => {
		const xhr = new XMLHttpRequest()
		const seen: string[] = []
		xhr.onreadystatechange = () => seen.push(xhr.getAllResponseHeaders().toLowerCase())
		xhr.open('GET', url + '/text')

		await send(xhr, false)

		expect(seen[0]).toBe('')
		expect(seen.slice(1).join('')).not.toMatch(/200 ok|http\/1\./)
	})
})

describe('overridemimetype', () => {
	const shiftJisText = (): string =>
		statusURL({
			type: encodeURIComponent('text/plain;charset=iso-8859-1'),
			content: '%3Cmsg%3E%83%65%83%58%83%67%3C%2Fmsg%3E',
		})
	const windows1252 = (): string =>
		statusURL({
			type: encodeURIComponent('text/plain;charset=windows-1252'),
			content: '%C2%F0',
		})

	it.each([3, 4])('throws InvalidStateError in state %i', async (state) => {
		const xhr = new XMLHttpRequest()
		let error: string | undefined
		let textBefore = ''
		xhr.onreadystatechange = () => {
			if (xhr.readyState === state && textBefore === '') {
				textBefore = xhr.responseText
				error = thrownName(() => xhr.overrideMimeType('application/xml;charset=Shift-JIS'))
			}
		}
		xhr.open('GET', shiftJisText())

		await send(xhr, false)

		expect(error).toBe('InvalidStateError')
		expect(xhr.responseText.startsWith(textBefore)).toBe(true)
		expect(xhr.responseXML).toBeNull()
	})

	it.each([
		['UNSENT', 0, 'text/html;charset=iso-8859-1'],
		['OPENED', 1, 'text/html;charset=iso-8859-1'],
		['HEADERS_RECEIVED', 2, 'text/html;charset=UTF-8'],
	])('forces Shift-JIS in the %s state', async (_, state, type) => {
		const xhr = new XMLHttpRequest()
		const override = () => xhr.overrideMimeType('text/plain;charset=Shift-JIS')
		if (state === 0) {
			override()
		}
		xhr.onreadystatechange = () => {
			if (xhr.readyState === 2 && state === 2) {
				override()
			}
		}
		xhr.open('GET', statusURL({ type: encodeURIComponent(type), content: '%83%65%83%58%83%67' }))
		if (state === 1) {
			override()
		}

		await send(xhr, false, '')

		expect(xhr.responseText).toBe('テスト')
	})

	it('forces UTF-8 in the OPENED state', async () => {
		const xhr = new XMLHttpRequest()
		xhr.open(
			'GET',
			statusURL({
				type: encodeURIComponent('text/html;charset=Shift-JIS'),
				content: encodeURIComponent('テスト'),
			}),
		)
		xhr.overrideMimeType('text/plain;charset=UTF-8')

		await send(xhr, false, '')

		expect(xhr.responseText).toBe('テスト')
	})

	it('is not reset by open()', async () => {
		const xhr = new XMLHttpRequest()
		xhr.overrideMimeType('text/plain;charset=UTF-8')

		for (let index = 0; index < 2; index++) {
			xhr.open('GET', windows1252())

			await send(xhr, false)

			expect(xhr.responseText).toBe('\uFFFD\uFFFD')
		}
	})

	it.each([
		['keeps the response charset without an override charset', 'text/xml', 'Âð'],
		['overrides the charset with a bogus charset', 'text/plain;charset=342', '\uFFFD\uFFFD'],
	])('%s', async (_, mime, expected) => {
		const xhr = new XMLHttpRequest()
		xhr.open('GET', windows1252())
		xhr.overrideMimeType(mime)

		await send(xhr, false)

		expect(xhr.responseText).toBe(expected)
	})

	it.each(['bogus', 'bogus;charset=Shift_JIS'])(
		'does not override the encoding with the invalid MIME type %s',
		async (mime) => {
			const xhr = new XMLHttpRequest()
			xhr.open(
				'GET',
				statusURL({ type: encodeURIComponent('text/html;charset=windows-1252'), content: '%FF' }),
			)
			xhr.overrideMimeType(mime)

			await send(xhr, false)

			expect(xhr.responseText).toBe('ÿ')
			expect(xhr.getResponseHeader('Content-Type')).toBe('text/html;charset=windows-1252')
		},
	)

	it('overrides the MIME type with an invalid MIME type', async () => {
		const xhr = new XMLHttpRequest({ xmlParser: () => ({ nodeType: 9 }) as Document })
		xhr.open('GET', statusURL({ type: 'text/xml', content: encodeURIComponent('<x/>') }))
		xhr.overrideMimeType('bogus')

		await send(xhr, false)

		expect(xhr.responseXML).toBeNull()
		expect(xhr.getResponseHeader('Content-Type')).toBe('text/xml')
	})

	it.each([
		['', 'text/xml'],
		['content=thisshouldnotmakeadifferencebutdoes', 'text/xml'],
	])('uses text/xml as the Blob fallback type (%j)', async (query, type) => {
		const xhr = new XMLHttpRequest()
		xhr.open('GET', `${url}/status?${query}`)
		xhr.responseType = 'blob'

		await send(xhr, false)

		expect(xhr.getResponseHeader('Content-Type')).toBeNull()
		expect((xhr.response as Blob).type).toBe(type)
	})
})

describe('responsetype', () => {
	const types = ['', 'json', 'document', 'arraybuffer', 'blob', 'text', 'nosuchtype']
	const expected = (type: string): string => (type === 'nosuchtype' ? '' : type)
	const assign = (xhr: XMLHttpRequest, type: string): void => {
		xhr.responseType = type as XMLHttpRequestResponseType
	}

	it('starts empty', () => {
		expect(new XMLHttpRequest().responseType).toBe('')
	})

	it.each(types)('accepts %j while UNSENT, OPENED and sync OPENED', (type) => {
		const unsent = new XMLHttpRequest()
		assign(unsent, type)

		const opened = new XMLHttpRequest()
		opened.open('GET', url)
		assign(opened, type)

		const syncOpened = new XMLHttpRequest({ syncPolicy: 'enabled' })
		syncOpened.open('GET', url, false)
		assign(syncOpened, type)

		expect([unsent, opened, syncOpened].map((xhr) => xhr.responseType)).toEqual(
			Array.from({ length: 3 }, () => expected(type)),
		)
	})

	it.each(types)('accepts %j while HEADERS_RECEIVED', async (type) => {
		const xhr = new XMLHttpRequest()
		let seen: string | undefined
		xhr.onreadystatechange = () => {
			if (xhr.readyState === 2) {
				assign(xhr, type)
				seen = xhr.responseType
			}
		}
		xhr.open('GET', url + '/text')

		await send(xhr, false)

		expect(seen).toBe(expected(type))
	})

	it.each(types.flatMap((type) => [3, 4].map((state) => [type, state] as const)))(
		'rejects %j while in state %i unless the type is ignored',
		async (type, state) => {
			const xhr = new XMLHttpRequest()
			let outcome: string | undefined = 'not reached'
			xhr.onreadystatechange = () => {
				if (xhr.readyState === state && outcome === 'not reached') {
					outcome = thrownName(() => assign(xhr, type))
				}
			}
			xhr.open('GET', url + '/text')

			await send(xhr, false)

			expect(outcome).toBe(type === 'nosuchtype' ? undefined : 'InvalidStateError')
			expect(xhr.responseType).toBe('')
			expect(xhr.responseText).toBe('Hello world!')
		},
	)

	it.each(types)('rejects %j after a sync request is DONE unless ignored', (type) => {
		const xhr = new XMLHttpRequest({ syncPolicy: 'enabled' })
		xhr.open('GET', url + '/text', false)
		xhr.send()

		expect(thrownName(() => assign(xhr, type))).toBe(
			type === 'nosuchtype' ? undefined : 'InvalidStateError',
		)
		expect(xhr.responseType).toBe('')
	})
})

describe('send-content-type-string', () => {
	it.each([
		['a string', 'TEST', 'text/plain;charset=UTF-8'],
		[
			'an XML document',
			{ nodeType: 9, contentType: 'application/xml' },
			'application/xml;charset=UTF-8',
		],
		['an HTML document', { nodeType: 9, contentType: 'text/html' }, 'text/html;charset=UTF-8'],
	])('sends %s with its Content-Type', (_, body, type) => {
		const xhr = new XMLHttpRequest({ syncPolicy: 'enabled', documentSerializer: () => '<x/>' })
		xhr.open('POST', url + '/echo', false)

		xhr.send(body as Document | string)

		expect(xhr.getResponseHeader('x-request-content-type')).toBe(type)
	})
})

describe('send-redirect', () => {
	it.each([300, 304, 305, 306, 309, 310, 350, 399])(
		'returns a %i response unfollowed',
		async (code) => {
			const xhr = new XMLHttpRequest()
			xhr.open('GET', `${url}/redirect?status=${code}&to=/echo`)
			xhr.setRequestHeader('Content-Type', 'application/x-pony')

			await send(xhr, false, null)

			expect(xhr.status).toBe(code)
			expect(xhr.getResponseHeader('x-method')).toBeNull()
		},
	)

	const redirectCases: [number, string, boolean][] = [
		...[301, 302, 303, 307, 308].map((code): [number, string, boolean] => [code, 'GET', false]),
		...['POST', 'HEAD'].flatMap((method) =>
			[301, 302, 303, 307].map((code): [number, string, boolean] => [code, method, false]),
		),
		...['GET', 'POST', 'HEAD'].flatMap((method) =>
			[301, 302, 303, 307].map((code): [number, string, boolean] => [code, method, true]),
		),
	]

	it.each(redirectCases)('follows %i for %s (chained: %s)', async (code, method, chained) => {
		const location = chained ? encodeURIComponent(`/redirect?status=${code}&to=/echo`) : '/echo'
		const xhr = new XMLHttpRequest()
		xhr.open(method, `${url}/redirect?status=${code}&to=${location}`)
		xhr.setRequestHeader('Content-Type', 'application/x-pony')

		await send(xhr, false, null)

		const becomesGet = becomesGetAfter(code, method)
		expect(xhr.status).toBe(200)
		expect(xhr.getResponseHeader('x-method')).toBe(becomesGet ? 'GET' : method)
		expect(xhr.getResponseHeader('x-request-content-type')).toBe(
			becomesGet ? 'NO' : 'application/x-pony',
		)
	})

	it('turns an unknown method into GET on a 303', async () => {
		const xhr = new XMLHttpRequest()
		xhr.open('CHICKEN', methodURL + '/?redirect=303')
		xhr.setRequestHeader('Content-Type', 'application/x-pony')

		await send(xhr, false, null)

		expect(xhr.status).toBe(200)
		expect(echo(xhr).method).toBe('GET')
		expect(echo(xhr).headers['content-type']).toBeUndefined()
	})

	it('fails an infinite redirect loop with an error event', async () => {
		const xhr = new XMLHttpRequest()
		let errorFired = false
		xhr.onerror = () => {
			errorFired = true
		}
		xhr.open('GET', url + '/loop')

		await send(xhr, false, null)

		expect([errorFired, xhr.responseText, xhr.readyState]).toEqual([true, '', 4])
	})

	it.each([301, 302, 303, 307])('returns a %i without Location as is', async (code) => {
		const xhr = new XMLHttpRequest({
			xmlParser: (text) =>
				({ documentElement: { localName: /<(\w+)/.exec(text)?.[1] } }) as Document,
		})
		xhr.open(
			'GET',
			statusURL({
				code: String(code),
				text: encodeURIComponent('ABE ODDYSSEE'),
				type: 'text/xml',
				content: encodeURIComponent('<x>x</x>'),
			}),
		)

		await send(xhr, false, null)

		expect([xhr.status, xhr.statusText]).toEqual([code, 'ABE ODDYSSEE'])
		expect(xhr.responseXML?.documentElement.localName).toBe('x')
	})

	it.each([
		[302, 'http://127.0.0.1:1/'],
		[302, 'mailto:someone@example.org'],
		[303, 'http://127.0.0.1:1/'],
		[303, 'foobar:someone@example.org'],
	])('fails a %i to the bogus Location %s', async (code, location) => {
		const xhr = new XMLHttpRequest()
		xhr.open('GET', `${url}/redirect?status=${code}&to=${encodeURIComponent(location)}`)

		await send(xhr, false, null)

		expect([xhr.status, xhr.statusText]).toEqual([0, ''])
	})
})

describe('send-redirect-post-upload', () => {
	const stringBody = 'Test Message'.repeat(1000)

	it.each([
		['301', 301, stringBody],
		['302', 302, stringBody],
		['303', 303, stringBody],
		['307 (string)', 307, stringBody],
		['307 (blob)', 307, new Blob(Array.from({ length: 1000 }, () => 'Test Message'))],
	])('POSTs to a %s redirect', async (_, code, body) => {
		const xhr = new XMLHttpRequest()
		const actual: string[] = []
		let progressWhileOpened = false
		const push = (event: string) => {
			if (event !== actual.at(-1)) {
				actual.push(event)
			}
		}
		xhr.onreadystatechange = () => push(`xhr onreadystatechange ${xhr.readyState}`)
		xhr.onloadstart = () => push(`xhr loadstart ${xhr.readyState}`)
		xhr.onload = () => push(`xhr load ${xhr.readyState}`)
		xhr.onloadend = () => push(`xhr loadend ${xhr.readyState}`)
		xhr.upload.onloadstart = () => push(`upload loadstart ${xhr.readyState}`)
		xhr.upload.onloadend = () => push(`upload loadend ${xhr.readyState}`)
		xhr.upload.onprogress = () => {
			progressWhileOpened ||= xhr.readyState === 1
		}
		xhr.open('POST', `${url}/redirect?status=${code}&to=/echo`)

		await send(xhr, false, body)

		const resent = code === 307
		expect(actual).toEqual([
			'xhr onreadystatechange 1',
			'xhr loadstart 1',
			'upload loadstart 1',
			'upload loadend 1',
			'xhr onreadystatechange 2',
			'xhr onreadystatechange 3',
			'xhr onreadystatechange 4',
			'xhr load 4',
			'xhr loadend 4',
		])
		expect(progressWhileOpened).toBe(true)
		expect(xhr.status).toBe(200)
		expect(xhr.getResponseHeader('x-method')).toBe(resent ? 'POST' : 'GET')
		expect(xhr.getResponseHeader('x-request-content-type')).toBe(
			resent && typeof body === 'string' ? 'text/plain;charset=UTF-8' : 'NO',
		)
		expect(echo(xhr).body).toBe(resent ? stringBody : '')
	})
})

describe('setrequestheader-header-allowed', () => {
	it.each([
		'Authorization',
		'Pragma',
		'User-Agent',
		'Content-Transfer-Encoding',
		'Content-Type',
		'Overwrite',
		'If',
		'Status-URI',
		'X-Pink-Unicorn',
		"!#$%&'*+-.^_`|~0123456789abcdefghijklmnopqrstuvwxyz",
	])('sends %s', (header) => {
		const xhr = new XMLHttpRequest({ syncPolicy: 'enabled' })
		xhr.open('POST', url + '/echo', false)
		xhr.setRequestHeader(header, 't1')
		xhr.setRequestHeader(header, 't2')

		xhr.send(null)

		expect(echo(xhr).headers[header.toLowerCase()]).toBe('t1, t2')
	})
})

describe('setrequestheader-header-forbidden', () => {
	const sentValues = (xhr: XMLHttpRequest): string[] => Object.values(echo(xhr).headers)

	it('drops forbidden request headers', () => {
		const xhr = new XMLHttpRequest({ syncPolicy: 'enabled' })
		xhr.open('POST', url + '/echo', false)
		for (const header of [
			'Accept-Charset',
			'Accept-Encoding',
			'Connection',
			'Content-Length',
			'Cookie',
			'Cookie2',
			'Date',
			'DNT',
			'Expect',
			'Host',
			'Keep-Alive',
			'Referer',
			'TE',
			'Trailer',
			'Transfer-Encoding',
			'Upgrade',
			'Via',
			'Proxy-',
			'Proxy-LIES',
			'Proxy-Authorization',
			'Sec-',
			'Sec-X',
		]) {
			xhr.setRequestHeader(header, 'TEST')
		}

		xhr.send(null)

		expect(sentValues(xhr)).not.toContain('TEST')
	})

	const overrideHeaders = [
		'x-http-method-override',
		'x-http-method',
		'x-method-override',
		'X-HTTP-METHOD-OVERRIDE',
		'X-HTTP-METHOD',
		'X-METHOD-OVERRIDE',
	]

	it.each([
		'TRACE',
		'TRACK',
		'CONNECT',
		'trace',
		'track',
		'connect',
		'trace,',
		'GET,track ',
		' connect',
	])('drops method override headers naming the forbidden method %j', (method) => {
		for (const header of overrideHeaders) {
			const xhr = new XMLHttpRequest({ syncPolicy: 'enabled' })
			xhr.open('POST', url + '/echo', false)
			xhr.setRequestHeader(header, method)

			xhr.send(null)

			expect(echo(xhr).headers[header.toLowerCase()]).toBeUndefined()
		}
	})

	it.each(['GETTRACE', 'GET', '",TRACE",'])(
		'sends method override headers with the permitted value %j',
		(value) => {
			for (const header of overrideHeaders) {
				const xhr = new XMLHttpRequest({ syncPolicy: 'enabled' })
				xhr.open('POST', url + '/echo', false)
				xhr.setRequestHeader(header, value)

				xhr.send(null)

				expect(echo(xhr).headers[header.toLowerCase()]).toBe(value)
			}
		},
	)
})

describe('data-uri', () => {
	it.each([
		['GET', 'data:text/plain,Hello, World!', 'text/plain'],
		['GET', 'data:text/plain;base64,SGVsbG8sIFdvcmxkIQ==', 'text/plain'],
		['GET', 'data:text/html,Hello, World!', 'text/html'],
		['GET', 'data:text/html;charset=UTF-8,Hello, World!', 'text/html;charset=UTF-8'],
		['GET', 'data:image/png,Hello, World!', 'image/png'],
		['POST', 'data:text/plain,Hello, World!', 'text/plain'],
		['PUT', 'data:text/plain,Hello, World!', 'text/plain'],
		['DELETE', 'data:text/plain,Hello, World!', 'text/plain'],
		['HEAD', 'data:text/plain,Hello, World!', 'text/plain'],
		['UNICORN', 'data:text/plain,Hello, World!', 'text/plain'],
	])('serves %s %s as %s', async (method, dataURL, type) => {
		const xhr = new XMLHttpRequest()
		xhr.open(method, dataURL)

		await send(xhr, false, null)

		expect(xhr.responseText).toBe(method === 'HEAD' ? '' : 'Hello, World!')
		expect(xhr.status).toBe(200)
		expect(xhr.getResponseHeader('Content-Type')).toBe(type)
		expect(xhr.getAllResponseHeaders()).toMatch(/content-type:/i)
		expect(xhr.getAllResponseHeaders()).not.toMatch(/content-length:/i)
	})
})

it.each([true, false])(
	'WPT withCredentials accepts UNSENT/OPENED; rejects sent/DONE; async=%s',
	async (async) => {
		const xhr = new XMLHttpRequest({ syncPolicy: 'enabled' })

		expect(xhr.withCredentials).toBe(false)

		xhr.withCredentials = true

		expect(xhr.withCredentials).toBe(true)

		xhr.open('GET', url + '/trickle', async)
		xhr.withCredentials = false
		const done = completed(xhr)

		xhr.send()

		expect(() => {
			xhr.withCredentials = true
		}).toThrow(expect.objectContaining({ name: 'InvalidStateError' }))

		await done

		expect(() => {
			xhr.withCredentials = true
		}).toThrow(expect.objectContaining({ name: 'InvalidStateError' }))
	},
)

it('WPT repeated LOADING state notifications retain split UTF-8', async () => {
	const xhr = new XMLHttpRequest()
	let count = 0
	xhr.onreadystatechange = () => {
		if (xhr.readyState === 3) {
			count++
		}
	}
	xhr.open('GET', url + '/trickle')

	await send(xhr, false)

	expect(count).toBeGreaterThan(1)
	expect(xhr.responseText).toBe('a€bc')
})
