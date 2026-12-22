import { once } from 'node:events'
import { Worker } from 'node:worker_threads'
import { expect } from 'vitest'
import type { Options } from '#lib/options.js'
import { XMLHttpRequest } from '#lib/xhr.js'

export interface TestServer {
	server: Worker
	url: string
	otherURL: string
	tlsURL: string
	mismatchedTLSURL: string
	rawURL: string
}

export const startServer = async (): Promise<TestServer> => {
	const server = new Worker(new URL('./http-server.mts', import.meta.url))
	const [message] = (await once(server, 'message')) as [Omit<TestServer, 'server'>]

	return { server, ...message }
}

export const completed = (xhr: XMLHttpRequest): Promise<void> => {
	return new Promise((resolve) => xhr.addEventListener('loadend', () => resolve(), { once: true }))
}

export const send = async (
	xhr: XMLHttpRequest,
	sync: boolean,
	body?: Document | XMLHttpRequestBodyInit | null,
): Promise<void> => {
	const done = sync ? undefined : completed(xhr)

	xhr.send(body)
	await done
}

export const request = async (
	url: string,
	sync: boolean,
	body?: XMLHttpRequestBodyInit,
	options: Options = {},
): Promise<XMLHttpRequest> => {
	const xhr = new XMLHttpRequest({ syncPolicy: 'enabled', ...options })
	xhr.open(body === undefined ? 'GET' : 'POST', url, !sync)

	await send(xhr, sync, body)

	return xhr
}

export interface Echo {
	method: string
	path: string
	body: string
	headers: Record<string, string>
	socket: number
	clientCertificate: boolean
}

/** The request as seen by the test server's echo route. */
export const echo = (xhr: XMLHttpRequest): Echo => JSON.parse(xhr.responseText) as Echo

export type RecordedEvent = number | string

/**
 * Records events like WPT's `xmlhttprequest-event-order.js`: a `readystatechange` as the new ready state,
 * any other event as `type(loaded,total,lengthComputable)`, prefixed with `upload.` for upload events.
 */
export const recordEvents = (xhr: XMLHttpRequest): RecordedEvent[] => {
	const events: RecordedEvent[] = []
	xhr.addEventListener('readystatechange', () => events.push(xhr.readyState))
	for (const type of progressEventTypes) {
		xhr.addEventListener(type, (event) => events.push(formatEvent(event)))
		xhr.upload.addEventListener(type, (event) => events.push(`upload.${formatEvent(event)}`))
	}

	return events
}

/** Asserts the spec's request error steps: sync throws without events; async ends in `error` and `loadend` and never `load`. */
export const expectNetworkError = async (xhr: XMLHttpRequest, sync: boolean): Promise<void> => {
	const events = recordEvents(xhr)

	if (sync) {
		expect(() => xhr.send()).toThrow(expect.objectContaining({ name: 'NetworkError' }))
	} else {
		await send(xhr, false)
	}

	expect([xhr.readyState, xhr.status, xhr.statusText, xhr.responseText]).toEqual([4, 0, '', ''])
	if (sync) {
		expect(events).toEqual([])
	} else {
		expect(eventTypes(events)).toMatch(/^loadstart (2 (3 progress )*)?4 error loadend$/)
		expect(events.slice(-2)).toEqual(['error(0,0,false)', 'loadend(0,0,false)'])
	}
}

/** The name of the error `act` throws, or `undefined` when it returns. */
export const thrownName = (act: () => unknown): string | undefined => {
	try {
		act()
		return undefined
	} catch (error) {
		return error instanceof Error ? error.name : String(error)
	}
}

/** Event names without their progress values, space separated, for asserting sequences with repeated progress. */
export const eventTypes = (events: RecordedEvent[]): string =>
	events.map((event) => String(event).replace(/\(.*\)$/, '')).join(' ')

const progressEventTypes = ['loadstart', 'progress', 'abort', 'timeout', 'error', 'load', 'loadend']

const formatEvent = (event: Event): string => {
	const { loaded, total, lengthComputable } = event as ProgressEvent

	return `${event.type}(${loaded},${total},${lengthComputable})`
}
