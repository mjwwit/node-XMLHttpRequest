import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { request as httpRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { pipeline, type Readable, type Transform } from 'node:stream'
import { fileURLToPath } from 'node:url'
import {
	createBrotliDecompress,
	createGunzip,
	createInflate,
	createZstdDecompress,
} from 'node:zlib'
import { encodeBody, type Body, type EncodedBody } from './body.js'
import { utf8ContentType } from './mime.js'
import type { Options } from './options.js'

export interface RequestData {
	url: string
	method: string
	headers: Record<string, string>
	body: Body
	options: Options
}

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

export interface Observer {
	headers?: (head: ResponseHead) => void
	chunk?: (bytes: Buffer<ArrayBuffer>) => void
	upload?: (loaded: number, total: number) => void
}

interface EncodedRequest extends Omit<RequestData, 'body'> {
	body: EncodedBody['content']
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
	const encoded = encodeBody(data.body)

	const headers = Object.assign(
		Object.create(null) as Record<string, string>,
		{ accept: '*/*', 'user-agent': 'node-XMLHttpRequest' },
		data.headers,
	)
	if (encoded.contentType && !headers['content-type']) {
		headers['content-type'] = encoded.contentType
	}

	if (encoded.forceUTF8 && headers['content-type']) {
		headers['content-type'] = utf8ContentType(headers['content-type'])
	}

	if (encoded.content !== null) {
		headers['content-length'] = String(contentSize(encoded.content))
	} else if (['POST', 'PUT'].includes(data.method)) {
		headers['content-length'] = '0'
	}

	return requestURL({ ...data, headers, body: encoded.content }, { signal, observer, redirects: 0 })
}

/** Selects the options the transport reads, so callers can pass them to a worker. */
export const transportOptions = (options: Options): Options => {
	return pickOptions(options, transportOptionKeys)
}

const requestURL = (data: EncodedRequest, context: Context): Promise<Result> => {
	const url = new URL(data.url)

	if (url.protocol === 'data:' || url.protocol === 'file:') {
		return readResource(url, data, context)
	}

	if (!['http:', 'https:'].includes(url.protocol)) {
		return Promise.reject(new Error('Protocol not supported.'))
	}

	return requestHTTP(url, data, context)
}

const requestHTTP = (url: URL, data: EncodedRequest, context: Context): Promise<Result> => {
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

		req.method = method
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

		if (body === null) {
			req.end()
			return
		}

		pipeline(body instanceof Blob ? body.stream() : [body], req, (error) => {
			if (!error && !signal.aborted) {
				const size = contentSize(body)
				observer.upload?.(size, size)
			}
		})
	})
}

const acceptedEncodings = (url: URL, headers: Record<string, string>): string => {
	if (headers['range'] !== undefined) {
		return 'identity'
	}

	return url.protocol === 'https:' ? 'gzip, deflate, br, zstd' : 'gzip, deflate'
}

const contentSize = (content: Uint8Array | Blob): number => {
	return content instanceof Blob ? content.size : content.byteLength
}

const handleResponse = (
	res: IncomingMessage,
	url: URL,
	data: EncodedRequest,
	context: Context,
): Promise<Result> => {
	const status = res.statusCode ?? 0

	if (status === 101) {
		res.destroy()
		return Promise.reject(new Error('Protocol upgrades are not supported'))
	}

	const locations = res.headersDistinct['location'] ?? []
	if (
		[301, 302, 303, 307, 308].includes(status) &&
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

	const headers = Object.fromEntries(
		Object.entries(res.headersDistinct)
			.filter((entry): entry is [string, string[]] => entry[1] !== undefined)
			.map(([name, values]) => [name, values.join(', ')]),
	)
	const stream = decodedStream(res, data.method)
	const head: ResponseHead = {
		url: responseURL(url),
		status,
		statusText: res.statusMessage ?? '',
		headers,
		expectedLength: stream === res ? Number(headers['content-length']) || 0 : 0,
	}

	context.observer.headers?.(head)

	const limit = data.options.maxResponseSize ?? Infinity

	return readResponse(stream, res, limit, context.observer).then((bytes) => ({ ...head, bytes }))
}

const followRedirect = (
	location: string,
	status: number,
	url: URL,
	data: EncodedRequest,
	context: Context,
): Promise<Result> => {
	if (context.redirects >= (data.options.maxRedirects ?? 20)) {
		return Promise.reject(new Error('Too many redirects'))
	}

	let next: URL

	try {
		next = new URL(location, url)
	} catch {
		return Promise.reject(new Error('Unsafe redirect'))
	}

	if (
		!['https:', 'http:'].includes(next.protocol) ||
		((next.username || next.password) && next.origin !== url.origin)
	) {
		return Promise.reject(new Error('Unsafe redirect'))
	}

	if (
		data.options.followRedirects === 'no-downgrade' &&
		url.protocol === 'https:' &&
		next.protocol === 'http:'
	) {
		return Promise.reject(new Error('Insecure redirect'))
	}

	if (next.origin === url.origin && !next.username && !next.password) {
		next.username = url.username
		next.password = url.password
	}

	const headers = { ...data.headers }
	let options = data.options

	if (next.origin !== url.origin) {
		for (const name of ['authorization', 'proxy-authorization', 'cookie', 'host']) {
			delete headers[name]
		}
		options = withoutClientCertificate(options)
	}

	const toGet =
		((status === 301 || status === 302) && data.method === 'POST') ||
		(status === 303 && data.method !== 'GET' && data.method !== 'HEAD')
	if (toGet) {
		for (const name of [
			'content-length',
			'content-type',
			'content-encoding',
			'content-language',
			'content-location',
		]) {
			delete headers[name]
		}
	}

	return requestURL(
		{
			...data,
			url: next.href,
			headers,
			options,
			method: toGet ? 'GET' : data.method,
			body: toGet ? null : data.body,
		},
		{ ...context, redirects: context.redirects + 1 },
	)
}

const withoutClientCertificate = ({
	pfx: _pfx,
	key: _key,
	passphrase: _passphrase,
	cert: _cert,
	...options
}: Options): Options => Object.assign(Object.create(null) as Options, options)

const readResponse = (
	stream: Readable,
	response: IncomingMessage,
	limit: number,
	observer: Observer,
): Promise<Buffer<ArrayBuffer>> => {
	return new Promise((resolve, reject) => {
		const chunks: Buffer<ArrayBuffer>[] = []
		let size = 0
		response.on('error', reject)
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
	pipeline([response, ...streams], () => {})

	return streams.at(-1) ?? response
}

const contentDecoders = new Map<string, () => Transform>([
	['gzip', createGunzip],
	['x-gzip', createGunzip],
	['deflate', createInflate],
	['br', createBrotliDecompress],
	['zstd', createZstdDecompress],
])

const readResource = async (url: URL, data: EncodedRequest, context: Context): Promise<Result> => {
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

	if (bytes.byteLength > (data.options.maxResponseSize ?? Infinity)) {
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
	data: EncodedRequest,
	signal: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> => {
	if (data.options.allowFileSystemResources !== true) {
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

		if (stats.size > (data.options.maxResponseSize ?? Infinity)) {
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

const tlsOptionKeys = [
	'pfx',
	'key',
	'passphrase',
	'cert',
	'ca',
	'ciphers',
	'rejectUnauthorized',
] as const satisfies readonly (keyof Options)[]

const transportOptionKeys = [
	...tlsOptionKeys,
	'agent',
	'autoUnref',
	'allowFileSystemResources',
	'followRedirects',
	'maxRedirects',
	'maxResponseSize',
] as const satisfies readonly (keyof Options)[]

const tlsOptions = (options: Options): Pick<Options, (typeof tlsOptionKeys)[number]> => {
	return pickOptions(options, tlsOptionKeys)
}

const pickOptions = <Key extends keyof Options>(
	options: Options,
	keys: readonly Key[],
): Pick<Options, Key> => {
	return Object.fromEntries(
		keys.filter((key) => Object.hasOwn(options, key)).map((key) => [key, options[key]]),
	) as Pick<Options, Key>
}
