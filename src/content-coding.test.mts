import type { IncomingMessage } from 'node:http'
import { Readable } from 'node:stream'
import { buffer } from 'node:stream/consumers'
import { deflateRawSync, deflateSync, gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { decodedStream } from '#lib/content-coding.js'

const text = Buffer.from('compressed ✓ '.repeat(1000))
const gzipped = gzipSync(text)

const decode = async (coding: string, chunks: Buffer[]): Promise<Buffer> => {
	const response = Object.assign(Readable.from(chunks), {
		headers: { 'content-encoding': coding },
	})
	return buffer(decodedStream(response as unknown as IncomingMessage))
}

const bytesOf = (data: Buffer): Buffer[] => Array.from(data, (byte) => Buffer.from([byte]))

/** A member header with an extra field, a name, a comment and a header checksum. */
const gzipWithAllHeaderFields = Buffer.concat([
	Buffer.from([0x1f, 0x8b, 8, 2 | 4 | 8 | 16, 0, 0, 0, 0, 0, 3, 3, 0, 1, 2, 3]),
	Buffer.from('name\0comment\0'),
	Buffer.from([0, 0]),
	gzipped.subarray(10),
])

describe.each([
	['gzip', gzipped],
	['gzip with every header field', gzipWithAllHeaderFields],
	['deflate', deflateSync(text)],
	['deflate without zlib header', deflateRawSync(text)],
])('%s', (name, data) => {
	const coding = name.split(' ')[0] ?? ''

	it.each(['', '\n', '\n\n', '\0'.repeat(20), 'junk after the end '.repeat(20)])(
		'ignores trailing bytes %j, in one chunk, separate or byte by byte',
		async (trailing) => {
			const body = Buffer.concat([data, Buffer.from(trailing)])

			for (const chunks of [[body], [data, Buffer.from(trailing)], bytesOf(body)]) {
				expect(await decode(coding, chunks)).toEqual(text)
			}
		},
	)

	it('decodes an empty body and the start of a truncated one', async () => {
		expect(await decode(coding, [])).toHaveLength(0)

		const decoded = await decode(coding, [data.subarray(0, data.length - 12)])

		expect(text.subarray(0, decoded.length)).toEqual(decoded)
	})
})

it('decodes consecutive gzip members, however they are split', async () => {
	const body = Buffer.concat([gzipped, gzipSync('second'), gzipSync('third')])
	const expected = Buffer.concat([text, Buffer.from('secondthird')])

	expect(await decode('gzip', [body])).toEqual(expected)
	expect(await decode('gzip', bytesOf(body))).toEqual(expected)
})

it('rejects a gzip body with a wrong checksum', async () => {
	const corrupt = Buffer.from(gzipped)
	corrupt.writeUInt32LE(0, corrupt.length - 8)

	await expect(decode('gzip', [corrupt, Buffer.from('\n\n')])).rejects.toThrow('checksum')
	await expect(decode('gzip', [corrupt])).rejects.toThrow('checksum')
})

it('rejects gzip headers that are invalid or never end', async () => {
	const endlessName = Buffer.concat([
		Buffer.from([0x1f, 0x8b, 8, 8, 0, 0, 0, 0, 0, 3]),
		Buffer.alloc(70_000, 'a'),
	])

	await expect(decode('gzip', [Buffer.from('not gzip')])).rejects.toThrow('Invalid gzip header')
	await expect(decode('gzip', [endlessName])).rejects.toThrow('Invalid gzip header')
})
