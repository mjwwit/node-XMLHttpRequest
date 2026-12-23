import { request as httpRequest, type ClientRequest, type IncomingMessage } from 'node:http'
import { Agent as HttpsAgent, globalAgent, request as httpsRequest } from 'node:https'
import { pipeline, type Readable } from 'node:stream'
import { setImmediate as eventLoopTurn } from 'node:timers/promises'
import { noBody, type ExtractedBody } from './body.js'
import { decodedStream } from './content-coding.js'
import { utf8ContentType } from './mime.js'
import { nullPrototypeObject } from './null-prototype.js'
import { pickOptions, tlsOptionKeys, type NormalizedOptions, type TLSOptionKey } from './options.js'
import { readResource } from './resource.js'
import { joinChunks, responseTooLarge } from './response-bytes.js'
import { isHttpURL, responseURL, withoutCredentials } from './url.js'

export interface RequestData {
	url: string
	method: string
	/** Header values by lowercase name. */
	headers: Record<string, string>
	/** The names to send for `headers`, in the caller's case, by lowercase name. */
	headerNames: Record<string, string>
	body: ExtractedBody
	options: TransportOptions
}

/** The options the transport reads; synchronous requests pass only these to the worker. */
export type TransportOptions = Pick<NormalizedOptions, TransportOptionKey>

export interface ResponseHead {
	url: string
	status: number
	statusText: string
	headers: Record<string, string>
	/** Decoded body bytes to expect; 0 when unknown, including when a content coding is decoded. */
	expectedLength: number
	/** Whether the response has no body at all, as opposed to an empty one. */
	nullBody: boolean
}

export interface Result extends ResponseHead {
	bytes: Uint8Array<ArrayBuffer>
}

interface Observer {
	headers?: (head: ResponseHead) => void
	chunk?: (bytes: Buffer<ArrayBuffer>) => void
	uploadProgress?: (loaded: number, total: number) => void
	uploadDone?: (total: number) => void
}

export interface RequestContext {
	signal: AbortSignal
	observer: Observer
	redirects: number
}

export const performRequest = async (
	data: RequestData,
	signal: AbortSignal,
	observer: Observer = {},
): Promise<Result> => {
	const { body } = data

	const headers = nullPrototypeObject<Record<string, string>>(defaultHeaders, data.headers)
	if (body.contentType && headers['content-type'] === undefined) {
		headers['content-type'] = body.contentType
	}

	if (body.forceUTF8 && headers['content-type']) {
		headers['content-type'] = utf8ContentType(headers['content-type'])
	}

	if (body.content !== null) {
		headers['content-length'] = String(body.length)
	} else if (['POST', 'PUT'].includes(data.method)) {
		headers['content-length'] = '0'
	}

	return requestURL({ ...data, headers }, { signal, observer, redirects: 0 })
}

export const transportOptions = (options: TransportOptions): TransportOptions => {
	return pickOptions(options, transportOptionKeys)
}

const defaultHeaders = { accept: '*/*', 'user-agent': 'node-XMLHttpRequest' }

const requestURL = (data: RequestData, context: RequestContext): Promise<Result> => {
	const url = new URL(data.url)

	if (url.protocol === 'data:' || url.protocol === 'file:') {
		return readResource(url, data, context)
	}

	if (!isHttpURL(url)) {
		return Promise.reject(new Error('Protocol not supported.'))
	}

	return requestHTTP(url, data, context)
}

const requestHTTP = (url: URL, data: RequestData, context: RequestContext): Promise<Result> => {
	const { method, headers, headerNames, options } = data

	return new Promise((resolve, reject) => {
		let settled = false
		const onError = (error: Error): void => {
			if (settled) {
				return
			}

			settled = true
			if (idempotentMethods.includes(method) && lostReusedConnection(req, error)) {
				resolve(requestHTTP(url, data, context))
			} else {
				reject(error)
			}
		}

		const request = url.protocol === 'https:' ? httpsRequest : httpRequest
		const req = request(
			withoutCredentials(url),
			{ ...tlsOptions(options), method, agent: options.agent, signal: context.signal },
			(res) => {
				settled = true
				res.on('error', reject)
				upload.responseReceived()
				resolve(handleResponse(req, res, url, data, context))
			},
		)

		preserveMethodCase(req, method)
		for (const [name, value] of Object.entries(headers)) {
			req.setHeader(headerNames[name] ?? name, value)
		}
		if (!req.hasHeader('accept-encoding')) {
			req.setHeader('accept-encoding', acceptedEncodings(url, headers))
		}
		if (hasCredentials(url) && !req.hasHeader('authorization')) {
			req.setHeader('authorization', basicAuthorization(url))
		}

		req.on('error', onError)
		req.on('upgrade', (_res, socket) => {
			socket.destroy()
			onError(new Error('Protocol upgrades are not supported'))
		})
		req.on('socket', (socket) => {
			if (options.autoUnref) {
				socket.unref()
			}
		})

		const upload = sendBody(req, data.body, context, onError)
	})
}

const idempotentMethods = ['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE']

/** A server may close an idle connection just as a request is sent on it. That says nothing about the request itself. */
const lostReusedConnection = (req: ClientRequest, error: NodeJS.ErrnoException): boolean => {
	return req.reusedSocket && (error.code === 'ECONNRESET' || error.code === 'EPIPE')
}

/** Node's own conversion throws on a `%` that isn't part of an escape; Fetch keeps it as is. */
const basicAuthorization = ({ username, password }: URL): string => {
	const credentials = Buffer.concat([
		percentDecode(username),
		Buffer.from(':'),
		percentDecode(password),
	])

	return `Basic ${credentials.toString('base64')}`
}

const percentDecode = (value: string): Buffer => {
	const decoded = value.replace(/%([0-9a-f]{2})/gi, (_escape, hex: string) =>
		String.fromCharCode(Number.parseInt(hex, 16)),
	)

	return Buffer.from(decoded, 'latin1')
}

/** Node upper-cases the request option's method; XHR sends custom methods as given. */
const preserveMethodCase = (req: ClientRequest, method: string): void => {
	req.method = method
}

interface Upload {
	/** Reports the upload as done if the server answered a complete body before Node reported it as sent. */
	responseReceived: () => void
}

const sendBody = (
	req: ClientRequest,
	{ content, length }: ExtractedBody,
	{ signal, observer }: RequestContext,
	onError: (error: Error) => void,
): Upload => {
	if (content === null) {
		req.end()
		return { responseReceived: () => {} }
	}

	let written = 0
	let done = false
	const reportDone = (): void => {
		if (!done && !signal.aborted) {
			done = true
			observer.uploadDone?.(length)
		}
	}
	const onWrite = (total: number): void => {
		written = total
	}
	const onSent = (sent: number): void => {
		if (!done && !signal.aborted && !req.destroyed) {
			observer.uploadProgress?.(sent, length)
		}
	}

	pipeline(uploadChunks(content, length, onWrite, onSent), req, (error) => {
		if (error) {
			onError(error)
		} else {
			reportDone()
		}
	})

	return {
		responseReceived: () => {
			if (written === length) {
				reportDone()
			}
		},
	}
}

/**
 * Yields the body in chunks; the request asks for the next one once it has room, which counts the previous one as sent.
 * The pause between chunks lets an early response, a timeout or other work through. There is none after the last chunk:
 * the request must end before a response to the complete body is handled.
 */
async function* uploadChunks(
	content: Uint8Array<ArrayBuffer> | Blob,
	length: number,
	onWrite: (total: number) => void,
	onSent: (total: number) => void,
): AsyncGenerator<Uint8Array> {
	let total = 0
	for await (const bytes of content instanceof Blob ? content.stream() : [content]) {
		for (const chunk of slices(bytes)) {
			total += chunk.byteLength
			onWrite(total)
			yield chunk
			if (total < length) {
				await eventLoopTurn()
				onSent(total)
			}
		}
	}
}

const uploadChunkSize = 64 * 1024

function* slices(bytes: Uint8Array<ArrayBuffer>): Generator<Uint8Array<ArrayBuffer>> {
	for (let offset = 0; offset < bytes.byteLength; offset += uploadChunkSize) {
		yield bytes.subarray(offset, offset + uploadChunkSize)
	}
}

const acceptedEncodings = (url: URL, headers: Record<string, string>): string => {
	if (headers['range'] !== undefined) {
		return 'identity'
	}

	return url.protocol === 'https:' ? 'gzip, deflate, br, zstd' : 'gzip, deflate'
}

/** Async so that anything thrown here rejects the request instead of crashing the process from Node's callback. */
const handleResponse = async (
	req: ClientRequest,
	res: IncomingMessage,
	url: URL,
	data: RequestData,
	context: RequestContext,
): Promise<Result> => {
	try {
		const status = res.statusCode ?? 0
		if (status === 101) {
			throw new Error('Protocol upgrades are not supported')
		}

		const locations = res.headersDistinct['location'] ?? []
		if (
			redirectStatuses.includes(status) &&
			locations.length > 0 &&
			data.options.followRedirects !== 'none'
		) {
			discardResponse(req, res)
			return await followRedirect(locations, status, url, data, context)
		}

		return await receiveResponse(res, url, data, context)
	} catch (error) {
		res.destroy()
		throw error
	}
}

const receiveResponse = async (
	res: IncomingMessage,
	url: URL,
	data: RequestData,
	{ observer }: RequestContext,
): Promise<Result> => {
	const status = res.statusCode ?? 0
	const headers = joinHeaderValues(res.headersDistinct)
	const nullBody = data.method === 'HEAD' || nullBodyStatuses.includes(status)
	const stream = nullBody ? res : decodedStream(res)
	const head: ResponseHead = {
		url: responseURL(url),
		status,
		statusText: res.statusMessage ?? '',
		headers,
		expectedLength: stream === res ? Number(headers['content-length']) || 0 : 0,
		nullBody,
	}

	observer.headers?.(head)
	const bytes = await readResponse(
		stream,
		res,
		data.options.maxResponseSize,
		nullBody ? {} : observer,
	)

	return { ...head, bytes: nullBody ? new Uint8Array() : bytes }
}

const nullBodyStatuses = [204, 205, 304]

/** Drains a small rest so the connection can be reused, and drops the connection if there is more to send or receive. */
const discardResponse = (req: ClientRequest, res: IncomingMessage): void => {
	if (!req.writableFinished) {
		req.destroy()
		return
	}

	let discarded = 0
	res.on('data', (chunk: Buffer) => {
		discarded += chunk.byteLength
		if (discarded > maxDiscardedBytes) {
			res.destroy()
		}
	})
}

const maxDiscardedBytes = 64 * 1024

const redirectStatuses = [301, 302, 303, 307, 308]

const joinHeaderValues = (headers: IncomingMessage['headersDistinct']): Record<string, string> => {
	return Object.fromEntries(
		Object.entries(headers)
			.filter((entry): entry is [string, string[]] => entry[1] !== undefined)
			.map(([name, values]) => [name, values.join(', ')]),
	)
}

const followRedirect = async (
	locations: string[],
	status: number,
	url: URL,
	data: RequestData,
	context: RequestContext,
): Promise<Result> => {
	const [location] = locations
	if (location === undefined || locations.length > 1) {
		throw new Error('Multiple Location headers')
	}
	if (context.redirects >= data.options.maxRedirects) {
		throw new Error('Too many redirects')
	}

	const next = redirectTarget(location, url, data.options.followRedirects)
	const crossOrigin = next.origin !== url.origin
	if (crossOrigin && next.protocol === 'https:' && mayHaveClientCertificate(data.options.agent)) {
		throw new Error('Cross-origin redirect with a client certificate agent')
	}

	const toGet = rewritesToGet(status, data.method)

	return requestURL(
		{
			...data,
			url: next.href,
			method: toGet ? 'GET' : data.method,
			headers: withoutHeaders(data.headers, [
				...(crossOrigin ? crossOriginStrippedHeaders : []),
				...(toGet ? requestBodyHeaders : []),
			]),
			body: toGet ? noBody : data.body,
			options: crossOrigin ? withoutClientCertificate(data.options) : data.options,
		},
		{ ...context, redirects: context.redirects + 1 },
	)
}

/** Resolves `location`, refusing non-HTTP(S) targets, credentials for another origin and (if configured) downgrades. Same-origin targets inherit the URL's credentials. */
const redirectTarget = (
	location: string,
	url: URL,
	policy: NormalizedOptions['followRedirects'],
): URL => {
	const next = URL.parse(location, url)
	if (next === null || !isHttpURL(next) || (hasCredentials(next) && next.origin !== url.origin)) {
		throw new Error('Unsafe redirect')
	}

	if (policy === 'no-downgrade' && url.protocol === 'https:' && next.protocol === 'http:') {
		throw new Error('Insecure redirect')
	}

	if (next.origin === url.origin && !hasCredentials(next)) {
		next.username = url.username
		next.password = url.password
	}

	return next
}

const hasCredentials = (url: URL): boolean => url.username !== '' || url.password !== ''

/** Fetch's redirect method rewrite: 303 makes everything but GET and HEAD a GET; 301 and 302 do so for POST only. */
const rewritesToGet = (status: number, method: string): boolean => {
	if (status === 303) {
		return method !== 'GET' && method !== 'HEAD'
	}

	return (status === 301 || status === 302) && method === 'POST'
}

const crossOriginStrippedHeaders = ['authorization', 'proxy-authorization', 'cookie', 'host']

const requestBodyHeaders = [
	'content-length',
	'content-type',
	'content-encoding',
	'content-language',
	'content-location',
]

const withoutHeaders = (
	headers: Record<string, string>,
	names: readonly string[],
): Record<string, string> => {
	return Object.fromEntries(Object.entries(headers).filter(([name]) => !names.includes(name)))
}

const clientCertificateKeys = ['pfx', 'key', 'passphrase', 'cert'] as const

const withoutClientCertificate = (options: TransportOptions): TransportOptions => {
	const copy = nullPrototypeObject<TransportOptions>(options)
	for (const key of clientCertificateKeys) {
		delete copy[key]
	}

	return copy
}

/**
 * Node merges an HTTPS agent's own options into every connection, so its certificate would reach any origin.
 * A `secureContext` can't be inspected, so it counts as having one.
 */
const mayHaveClientCertificate = (agent: TransportOptions['agent']): boolean => {
	const effectiveAgent = agent ?? globalAgent
	return (
		effectiveAgent instanceof HttpsAgent &&
		agentCertificateKeys.some((key) => effectiveAgent.options[key] !== undefined)
	)
}

const agentCertificateKeys = [
	...clientCertificateKeys,
	'secureContext',
	'clientCertEngine',
	'privateKeyEngine',
	'privateKeyIdentifier',
] as const

const readResponse = async (
	stream: Readable,
	response: IncomingMessage,
	limit: number,
	observer: Observer,
): Promise<Buffer<ArrayBuffer>> => {
	const { chunks, size } = await collectChunks(stream, response, limit, observer)
	return joinChunks(chunks, size)
}

const collectChunks = (
	stream: Readable,
	response: IncomingMessage,
	limit: number,
	observer: Observer,
): Promise<{ chunks: Buffer<ArrayBuffer>[]; size: number }> => {
	return new Promise((resolve, reject) => {
		const chunks: Buffer<ArrayBuffer>[] = []
		let size = 0
		stream.on('error', reject)
		stream.on('data', (chunk: Buffer<ArrayBuffer>) => {
			size += chunk.byteLength
			if (size > limit) {
				stream.destroy()
				response.destroy()
				reject(responseTooLarge())
				return
			}

			chunks.push(chunk)
			observer.chunk?.(chunk)
		})
		stream.on('end', () => resolve({ chunks, size }))
	})
}

const transportOptionKeys = [
	...tlsOptionKeys,
	'agent',
	'autoUnref',
	'allowFileSystemResources',
	'followRedirects',
	'maxRedirects',
	'maxResponseSize',
] as const satisfies readonly (keyof NormalizedOptions)[]

type TransportOptionKey = (typeof transportOptionKeys)[number]

const tlsOptions = (options: TransportOptions): Pick<TransportOptions, TLSOptionKey> => {
	return pickOptions(options, tlsOptionKeys)
}
