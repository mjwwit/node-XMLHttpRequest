import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { request as httpRequest, type ClientRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { pipeline, type Readable, type Transform } from 'node:stream'
import { fileURLToPath } from 'node:url'
import {
	createBrotliDecompress,
	createGunzip,
	createInflate,
	createZstdDecompress,
} from 'node:zlib'
import { noBody, type ExtractedBody } from './body.js'
import { utf8ContentType } from './mime.js'
import { nullPrototypeObject } from './null-prototype.js'
import { tlsOptionKeys, type NormalizedOptions, type TLSOptionKey } from './options.js'

export interface RequestData {
	url: string
	method: string
	headers: Record<string, string>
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
}

export interface Result extends ResponseHead {
	bytes: Uint8Array<ArrayBuffer>
}

interface Observer {
	headers?: (head: ResponseHead) => void
	chunk?: (bytes: Buffer<ArrayBuffer>) => void
	upload?: (loaded: number, total: number) => void
}

interface Context {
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
	if (body.contentType && !headers['content-type']) {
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

export const isHttpURL = (url: URL): boolean => {
	return url.protocol === 'http:' || url.protocol === 'https:'
}

const defaultHeaders = { accept: '*/*', 'user-agent': 'node-XMLHttpRequest' }

const requestURL = (data: RequestData, context: Context): Promise<Result> => {
	const url = new URL(data.url)

	if (url.protocol === 'data:' || url.protocol === 'file:') {
		return readResource(url, data, context)
	}

	if (!isHttpURL(url)) {
		return Promise.reject(new Error('Protocol not supported.'))
	}

	return requestHTTP(url, data, context)
}

const requestHTTP = (url: URL, data: RequestData, context: Context): Promise<Result> => {
	const { method, headers, body, options } = data
	const { signal, observer } = context

	return new Promise((resolve, reject) => {
		const request = url.protocol === 'https:' ? httpsRequest : httpRequest
		const req = request(
			url,
			{ ...tlsOptions(options), method, agent: options.agent, signal },
			(res) => {
				res.on('error', reject)
				resolve(handleResponse(res, url, data, context))
			},
		)

		preserveMethodCase(req, method)
		for (const [name, value] of Object.entries(headers)) {
			req.setHeader(name, value)
		}
		if (!req.hasHeader('accept-encoding')) {
			req.setHeader('accept-encoding', acceptedEncodings(url, headers))
		}

		req.on('error', reject)
		req.on('upgrade', (_res, socket) => {
			socket.destroy()
			reject(new Error('Protocol upgrades are not supported'))
		})
		req.on('socket', (socket) => {
			if (options.autoUnref) {
				socket.unref()
			}
		})

		const { content, length } = body
		if (content === null) {
			req.end()
			return
		}

		pipeline(content instanceof Blob ? content.stream() : [content], req, (error) => {
			if (!error && !signal.aborted) {
				observer.upload?.(length, length)
			}
		})
	})
}

/** Node upper-cases the request option's method; XHR sends custom methods as given. */
const preserveMethodCase = (req: ClientRequest, method: string): void => {
	req.method = method
}

const acceptedEncodings = (url: URL, headers: Record<string, string>): string => {
	if (headers['range'] !== undefined) {
		return 'identity'
	}

	return url.protocol === 'https:' ? 'gzip, deflate, br, zstd' : 'gzip, deflate'
}

const handleResponse = (
	res: IncomingMessage,
	url: URL,
	data: RequestData,
	context: Context,
): Promise<Result> => {
	const status = res.statusCode ?? 0

	if (status === 101) {
		res.destroy()
		return Promise.reject(new Error('Protocol upgrades are not supported'))
	}

	const locations = res.headersDistinct['location'] ?? []
	if (
		redirectStatuses.includes(status) &&
		locations.length > 0 &&
		data.options.followRedirects !== 'none'
	) {
		res.resume()
		const [location] = locations
		if (location === undefined || locations.length > 1) {
			return Promise.reject(new Error('Multiple Location headers'))
		}

		return followRedirect(location, status, url, data, context)
	}

	const headers = joinHeaderValues(res.headersDistinct)
	const stream = decodedStream(res, data.method)
	const head: ResponseHead = {
		url: responseURL(url),
		status,
		statusText: res.statusMessage ?? '',
		headers,
		expectedLength: stream === res ? Number(headers['content-length']) || 0 : 0,
	}

	context.observer.headers?.(head)

	return readResponse(stream, res, data.options.maxResponseSize, context.observer).then(
		(bytes) => ({ ...head, bytes }),
	)
}

const redirectStatuses = [301, 302, 303, 307, 308]

const joinHeaderValues = (headers: IncomingMessage['headersDistinct']): Record<string, string> => {
	return Object.fromEntries(
		Object.entries(headers)
			.filter((entry): entry is [string, string[]] => entry[1] !== undefined)
			.map(([name, values]) => [name, values.join(', ')]),
	)
}

const followRedirect = async (
	location: string,
	status: number,
	url: URL,
	data: RequestData,
	context: Context,
): Promise<Result> => {
	if (context.redirects >= data.options.maxRedirects) {
		throw new Error('Too many redirects')
	}

	const next = redirectTarget(location, url, data.options.followRedirects)
	const crossOrigin = next.origin !== url.origin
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

const withoutClientCertificate = ({
	pfx: _pfx,
	key: _key,
	passphrase: _passphrase,
	cert: _cert,
	...options
}: TransportOptions): TransportOptions => nullPrototypeObject<TransportOptions>(options)

const readResponse = (
	stream: Readable,
	response: IncomingMessage,
	limit: number,
	observer: Observer,
): Promise<Buffer<ArrayBuffer>> => {
	return new Promise((resolve, reject) => {
		const chunks: Buffer<ArrayBuffer>[] = []
		let size = 0
		stream.on('error', reject)
		stream.on('data', (chunk: Buffer<ArrayBuffer>) => {
			size += chunk.byteLength
			if (size > limit) {
				stream.destroy()
				response.destroy()
				reject(new Error('Response exceeds maxResponseSize'))
				return
			}

			chunks.push(chunk)
			observer.chunk?.(chunk)
		})
		stream.on('end', () => resolve(joinChunks(chunks, size)))
	})
}

/** Joins into a fresh, unpooled buffer that the sync worker can transfer instead of copy. */
const joinChunks = (chunks: Buffer[], size: number): Buffer<ArrayBuffer> => {
	const bytes = Buffer.alloc(size)
	let offset = 0
	for (const chunk of chunks) {
		offset += chunk.copy(bytes, offset)
	}

	return bytes
}

const decodedStream = (response: IncomingMessage, method: string): Readable => {
	if (method === 'HEAD' || [204, 304].includes(response.statusCode ?? 0)) {
		return response
	}

	const factories = (response.headers['content-encoding'] ?? '')
		.split(',')
		.map((coding) => coding.trim().toLowerCase())
		.filter((coding) => coding !== '')
		.map((coding) => contentDecoders.get(coding))

	if (factories.length === 0 || !factories.every((factory) => factory !== undefined)) {
		return response
	}

	const streams = factories.reverse().map((create) => create())
	pipeline([response, ...streams], reportedByLastStream)

	return streams.at(-1) ?? response
}

/** `pipeline` forwards a failure to the last stream, whose `error` event `readResponse` handles. */
const reportedByLastStream = (): void => {}

const contentDecoders = new Map<string, () => Transform>([
	['gzip', createGunzip],
	['x-gzip', createGunzip],
	['deflate', createInflate],
	['br', createBrotliDecompress],
	['zstd', createZstdDecompress],
])

const readResource = async (url: URL, data: RequestData, context: Context): Promise<Result> => {
	let bytes: Uint8Array<ArrayBuffer>
	let contentType = ''

	if (url.protocol === 'file:') {
		bytes = await readLocalFile(url, data, context.signal)
	} else {
		const response = await fetch(url, { signal: context.signal })
		const body = await response.arrayBuffer()
		bytes = data.method === 'HEAD' ? new Uint8Array() : new Uint8Array(body)
		contentType = response.headers.get('content-type') ?? ''
	}

	context.signal.throwIfAborted()

	if (bytes.byteLength > data.options.maxResponseSize) {
		throw new Error('Response exceeds maxResponseSize')
	}

	const head: ResponseHead = {
		url: responseURL(url),
		status: 200,
		statusText: 'OK',
		headers: contentType ? { 'content-type': contentType } : {},
		expectedLength: 0,
	}

	context.observer.headers?.(head)
	if (bytes.length) {
		context.observer.chunk?.(Buffer.from(bytes))
	}

	return { ...head, bytes }
}

const readLocalFile = async (
	url: URL,
	data: RequestData,
	signal: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> => {
	if (!data.options.allowFileSystemResources) {
		throw new Error(`Not allowed to load local resource: ${url.href}`)
	}

	if (data.method !== 'GET') {
		throw new Error('XMLHttpRequest: Only GET method is supported')
	}

	if (url.hostname) {
		throw new Error(`Not allowed to load remote file resource: ${url.href}`)
	}

	const file = await open(fileURLToPath(url), constants.O_RDONLY | nonBlocking)
	try {
		const stats = await file.stat()
		if (!stats.isFile()) {
			throw new Error(`Not a regular file: ${url.href}`)
		}

		if (stats.size > data.options.maxResponseSize) {
			throw new Error('Response exceeds maxResponseSize')
		}

		return new Uint8Array(await file.readFile({ signal }))
	} finally {
		await file.close()
	}
}

// Opens FIFOs without waiting for a writer; Windows has no O_NONBLOCK.
const nonBlocking: number = constants.O_NONBLOCK ?? 0

const responseURL = (url: URL): string => {
	const result = new URL(url)
	result.hash = ''

	return result.href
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

const pickOptions = <Source extends object, Key extends keyof Source>(
	options: Source,
	keys: readonly Key[],
): Pick<Source, Key> => {
	return Object.fromEntries(
		keys.filter((key) => Object.hasOwn(options, key)).map((key) => [key, options[key]]),
	) as Pick<Source, Key>
}
