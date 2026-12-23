import { constants } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { joinChunks, responseTooLarge } from './response-bytes.js'
import type { RequestContext, RequestData, ResponseHead, Result } from './transport.js'
import { responseURL } from './url.js'

/** Answers a `data:` or `file:` request. */
export const readResource = async (
	url: URL,
	data: RequestData,
	{ signal, observer }: RequestContext,
): Promise<Result> => {
	const { bytes, contentType } =
		url.protocol === 'file:'
			? { bytes: await readLocalFile(url, data, signal), contentType: '' }
			: await readDataURL(url, data, signal)

	signal.throwIfAborted()

	const head: ResponseHead = {
		url: responseURL(url),
		status: 200,
		statusText: 'OK',
		headers: contentType ? { 'content-type': contentType } : {},
		expectedLength: 0,
		nullBody: data.method === 'HEAD',
	}

	observer.headers?.(head)
	if (bytes.length) {
		observer.chunk?.(Buffer.from(bytes))
	}

	return { ...head, bytes }
}

const readDataURL = async (
	url: URL,
	data: RequestData,
	signal: AbortSignal,
): Promise<{ bytes: Uint8Array<ArrayBuffer>; contentType: string }> => {
	const response = await fetch(url, { signal })
	const bytes = new Uint8Array(await response.arrayBuffer())
	if (bytes.byteLength > data.options.maxResponseSize) {
		throw responseTooLarge()
	}

	return {
		bytes: data.method === 'HEAD' ? new Uint8Array() : bytes,
		contentType: response.headers.get('content-type') ?? '',
	}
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
		throw new Error('Local resources only support the GET method')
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
			throw responseTooLarge()
		}

		return await readUpTo(file, data.options.maxResponseSize, signal)
	} finally {
		await file.close()
	}
}

/** Counts while reading, because files such as those in `/proc` report a size of 0. */
const readUpTo = async (
	file: FileHandle,
	limit: number,
	signal: AbortSignal,
): Promise<Buffer<ArrayBuffer>> => {
	const chunks: Buffer[] = []
	let size = 0
	const stream = file.createReadStream({ autoClose: false, highWaterMark: 1024 * 1024, signal })
	for await (const chunk of stream as AsyncIterable<Buffer>) {
		size += chunk.byteLength
		if (size > limit) {
			throw responseTooLarge()
		}
		chunks.push(chunk)
	}

	return joinChunks(chunks, size)
}

// Opens FIFOs without waiting for a writer; Windows has no O_NONBLOCK.
const nonBlocking: number = constants.O_NONBLOCK ?? 0
