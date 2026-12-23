import type { IncomingMessage } from 'node:http'
import { pipeline, Transform, type Readable } from 'node:stream'
import {
	constants as zlibConstants,
	crc32,
	createBrotliDecompress,
	createGunzip,
	createInflate,
	createInflateRaw,
	createZstdDecompress,
	type InflateRaw,
} from 'node:zlib'

/** Like undici, which caps chained codings because each one allocates a decompressor. */
const maxContentCodings = 5

/** The response body with its content codings removed, or `response` itself when there are none or one is unknown. */
export const decodedStream = (response: IncomingMessage): Readable => {
	const codings = contentCodings(response.headers['content-encoding'] ?? '')
	if (codings.length > maxContentCodings) {
		throw new Error('Too many content codings')
	}

	const factories = codings.map((coding) => contentDecoders.get(coding))
	if (factories.length === 0 || !factories.every((factory) => factory !== undefined)) {
		return response
	}

	const streams = factories.reverse().map((create) => create())
	pipeline([response, ...streams], reportedByLastStream)

	return streams.at(-1) ?? response
}

const contentCodings = (header: string): string[] => {
	return header
		.split(',')
		.map((coding) => coding.trim().toLowerCase())
		.filter((coding) => coding !== '' && coding !== 'identity')
}

/** `pipeline` forwards a failure to the last stream, whose `error` event the reader handles. */
const reportedByLastStream = (): void => {}

/** Flushing instead of finishing at the end accepts empty and truncated bodies, as browsers do. */
const zlibOptions = { finishFlush: zlibConstants.Z_SYNC_FLUSH }

const contentDecoders = new Map<string, () => Transform>([
	['gzip', () => createInflateDecoder([firstGzipMember, laterGzipMembers])],
	['x-gzip', () => createInflateDecoder([firstGzipMember, laterGzipMembers])],
	['deflate', () => createInflateDecoder([zlibOrRawDeflate])],
	['br', () => createBrotliDecompress({ finishFlush: zlibConstants.BROTLI_OPERATION_FLUSH })],
	['zstd', () => createZstdDecompress({ finishFlush: zlibConstants.ZSTD_e_flush })],
])

type Inflate = Pick<InflateRaw, 'bytesWritten'> & Transform

/** Picks the decompressor for the data in `head` and where it starts; `null` asks for more bytes. */
type InflateStage = (
	head: Buffer,
	previousChecksum: number,
) => { inflate: Inflate; offset: number } | 'ignore' | null

/** Servers send `deflate` both zlib-wrapped, as specified, and raw; browsers accept either. */
const zlibOrRawDeflate: InflateStage = (head) => ({
	inflate: hasZlibHeader(head) ? createInflate(zlibOptions) : createInflateRaw(zlibOptions),
	offset: 0,
})

/** A zlib stream starts with a byte whose low nibble is 8, the deflate compression method. */
const hasZlibHeader = (head: Buffer): boolean => ((head[0] ?? 0) & 0x0f) === 8

/** Node's gunzip fails on bytes after a member that aren't another one, so the first member is inflated separately. */
const firstGzipMember: InflateStage = (head) => {
	const offset = gzipHeaderLength(head)
	return offset === null ? null : { inflate: createInflateRaw(zlibOptions), offset }
}

const laterGzipMembers: InflateStage = (head, previousChecksum) => {
	if (head.length >= 4 && head.readUInt32LE(0) !== previousChecksum) {
		throw new Error('Incorrect gzip checksum')
	}
	if (head.length < gzipTrailerLength + gzipMagic.length) {
		return null
	}

	return isGzip(head.subarray(gzipTrailerLength))
		? { inflate: createGunzip(zlibOptions), offset: gzipTrailerLength }
		: 'ignore'
}

const gzipMagic = Buffer.from([0x1f, 0x8b])
const gzipTrailerLength = 8
const maxGzipHeaderLength = 64 * 1024
const gzipFlags = { headerChecksum: 2, extra: 4, name: 8, comment: 16 }

const isGzip = (bytes: Buffer): boolean => bytes.subarray(0, gzipMagic.length).equals(gzipMagic)

/** Length of the RFC 1952 member header that `head` starts with, or `null` while it is incomplete. */
const gzipHeaderLength = (head: Buffer): number | null => {
	const isPossible = gzipMagic.subarray(0, head.length).equals(head.subarray(0, gzipMagic.length))
	if (!isPossible || head.length > maxGzipHeaderLength) {
		throw new Error('Invalid gzip header')
	}
	if (head.length < 12) {
		return null
	}

	const flags = head.readUInt8(3)
	let length = 10
	if (flags & gzipFlags.extra) {
		length += 2 + head.readUInt16LE(length)
	}
	for (const flag of [gzipFlags.name, gzipFlags.comment]) {
		if (flags & flag) {
			const terminator = head.indexOf(0, length)
			if (terminator === -1) {
				return null
			}
			length = terminator + 1
		}
	}
	if (flags & gzipFlags.headerChecksum) {
		length += 2
	}

	return head.length < length ? null : length
}

/** Runs the stages one after another, each on the bytes the previous one left, and ignores bytes after the last. */
const createInflateDecoder = (stages: InflateStage[]): Transform => {
	const remainingStages = [...stages]
	let head: Buffer = Buffer.alloc(0)
	let inflate: Inflate | undefined
	let checksum = 0

	const start = (bytes: Buffer, output: Transform): Buffer | null => {
		head = Buffer.concat([head, bytes])
		const started = remainingStages[0]?.(head, checksum) ?? null
		if (started === null) {
			return null
		}
		if (started === 'ignore') {
			remainingStages.length = 0
			return null
		}

		const data = head.subarray(started.offset)
		head = Buffer.alloc(0)
		checksum = 0
		inflate = started.inflate
		inflate.on('data', (decoded: Buffer) => {
			checksum = crc32(decoded, checksum)
			output.push(decoded)
		})
		inflate.on('error', (error) => output.destroy(error))

		return data
	}

	const decode = async (chunk: Buffer, output: Transform): Promise<void> => {
		let input: Buffer | null = chunk
		while (input !== null && remainingStages.length > 0) {
			if (inflate === undefined) {
				input = start(input, output)
			}
			if (inflate === undefined || input === null) {
				return
			}

			input = await bytesAfterEnd(inflate, input)
			if (input !== null) {
				inflate = undefined
				remainingStages.shift()
			}
		}
	}

	return new Transform({
		transform(chunk: Buffer, _encoding, callback) {
			decode(chunk, this).then(() => callback(), callback)
		},
		flush(callback) {
			if (inflate !== undefined) {
				inflate.once('end', () => callback())
				inflate.end()
			} else if (head.length > 0 && remainingStages.length === stages.length) {
				callback(new Error('Incomplete compressed data'))
			} else {
				callback()
			}
		},
		destroy(error, callback) {
			inflate?.destroy()
			callback(error)
		},
	})
}

/**
 * Inflates `chunk` and resolves with the bytes past the end of the compressed data, or `null` when it goes on.
 * Node ends the stream without calling the write callback when input is left over.
 */
const bytesAfterEnd = (inflate: Inflate, chunk: Buffer): Promise<Buffer | null> => {
	const consumedBefore = inflate.bytesWritten

	return new Promise((resolve) => {
		const onEnd = (): void => resolve(chunk.subarray(inflate.bytesWritten - consumedBefore))
		inflate.once('end', onEnd)
		inflate.write(chunk, () => {
			inflate.off('end', onEnd)
			resolve(null)
		})
	})
}
