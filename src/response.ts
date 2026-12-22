import type { MIMEType } from 'node:util'
import { decodeText, type StreamDecoder, textDecoderFor } from './body.js'
import { responseHeaders } from './headers.js'
import { extractMime, isHtmlMime, isXmlMime, parseMime } from './mime.js'
import type { Options } from './options.js'
import type { ResponseHead } from './transport.js'

export class ResponseData {
	head: ResponseHead | null = null
	#chunks: Buffer<ArrayBuffer>[] = []
	#bytes: Buffer<ArrayBuffer> | undefined
	size = 0

	get bytes(): Buffer<ArrayBuffer> {
		if (this.#bytes === undefined) {
			this.#bytes = Buffer.concat(this.#chunks, this.size)
			this.#chunks = [this.#bytes]
		}

		return this.#bytes
	}

	set bytes(bytes: Buffer<ArrayBuffer>) {
		this.#resetText()
		this.#bytes = bytes
		this.#chunks = [bytes]
		this.size = bytes.length
	}

	append(bytes: Buffer<ArrayBuffer>): void {
		this.#chunks.push(bytes)
		this.#bytes = undefined
		this.size += bytes.length
	}

	mimeOverride = ''
	type: XMLHttpRequestResponseType = ''
	#cached: unknown = undefined
	#xml: Document | null | undefined
	#text = ''
	#textDecoder: StreamDecoder | null = null
	#decodedSize = 0
	#textComplete = false

	constructor(readonly options: Options) {}

	get mime(): string {
		return this.mimeOverride || this.#responseMime()?.toString() || 'text/xml'
	}

	get encoding(): string {
		return (
			parseMime(this.mimeOverride)?.params.get('charset') ??
			this.#responseMime()?.params.get('charset') ??
			'utf-8'
		)
	}

	#responseMime(): MIMEType | null {
		return extractMime(this.head?.headers['content-type'] ?? '')
	}

	get headers(): Record<string, string> {
		return responseHeaders(this.head?.headers ?? {})
	}

	reset(): void {
		this.head = null
		this.#chunks = []
		this.#bytes = undefined
		this.size = 0
		this.#cached = undefined
		this.#xml = undefined
		this.#resetText()
	}

	#resetText(): void {
		this.#text = ''
		this.#textDecoder = null
		this.#decodedSize = 0
		this.#textComplete = false
	}

	text(state: number): string {
		if (this.type !== '' && this.type !== 'text') {
			throw new DOMException(
				'responseText is only available for text responses',
				'InvalidStateError',
			)
		}

		if (state < 3) {
			return ''
		}

		if (typeof this.options.textDecoder === 'function') {
			return decodeText(this.bytes, this.encoding, this.options, state === 4)
		}

		return this.#decodeNewText(state === 4)
	}

	#decodeNewText(final: boolean): string {
		if (this.#textComplete) {
			return this.#text
		}

		this.#textDecoder ??= textDecoderFor(this.#leadingBytes(), this.encoding, final)
		if (this.#textDecoder === null) {
			return ''
		}

		for (const chunk of this.#chunksFrom(this.#decodedSize)) {
			this.#text += this.#textDecoder.decode(chunk, { stream: true })
		}
		this.#decodedSize = this.size

		if (final) {
			this.#text += this.#textDecoder.decode()
			this.#textComplete = true
		}

		return this.#text
	}

	#leadingBytes(): Buffer {
		const leading: Buffer[] = []
		let length = 0
		for (const chunk of this.#chunks) {
			if (length >= 3) {
				break
			}
			leading.push(chunk.subarray(0, 3 - length))
			length += leading.at(-1)?.length ?? 0
		}

		return Buffer.concat(leading)
	}

	*#chunksFrom(offset: number): Generator<Buffer> {
		let start = 0
		for (const chunk of this.#chunks) {
			const end = start + chunk.length
			if (end > offset) {
				yield chunk.subarray(Math.max(0, offset - start))
			}
			start = end
		}
	}

	xml(state: number): Document | null {
		if (this.type !== '' && this.type !== 'document') {
			throw new DOMException(
				'responseXML is only available for document responses',
				'InvalidStateError',
			)
		}

		if (state !== 4 || this.head === null) {
			return null
		}

		const mime = parseMime(this.mime)
		if (mime === null || !(isHtmlMime(mime) || isXmlMime(mime))) {
			return null
		}

		if (this.type === '' && isHtmlMime(mime)) {
			return null
		}

		if (this.#xml !== undefined) {
			return this.#xml
		}

		try {
			this.#xml =
				this.options.xmlParser?.(decodeText(this.bytes, this.encoding, this.options)) ?? null
		} catch {
			this.#xml = null
		}

		return this.#xml
	}

	value(state: number): unknown {
		if (this.type === '' || this.type === 'text') {
			return this.text(state)
		}

		if (state !== 4 || this.head === null) {
			return null
		}

		if (this.#cached !== undefined) {
			return this.#cached
		}

		switch (this.type) {
			case 'arraybuffer':
				this.#cached =
					this.bytes.byteOffset === 0 && this.bytes.byteLength === this.bytes.buffer.byteLength
						? this.bytes.buffer
						: new Uint8Array(this.bytes).buffer
				break

			case 'blob':
				this.#cached = new Blob(this.#chunks, { type: this.mime })
				break

			case 'json':
				try {
					this.#cached = JSON.parse(new TextDecoder().decode(this.bytes)) as unknown
				} catch {
					this.#cached = null
				}
				break

			case 'document':
				this.#cached = this.xml(state)
				break
		}

		return this.#cached
	}
}
