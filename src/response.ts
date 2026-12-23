import { MIMEType } from 'node:util'
import {
	declarationLimit,
	htmlEncoding,
	mayDeclareXmlEncoding,
	xmlEncoding,
} from './declared-encoding.js'
import { responseHeaders } from './headers.js'
import { extractMime, isHtmlMime, isXmlMime, parseMime } from './mime.js'
import { nullPrototypeObject } from './null-prototype.js'
import type { Options } from './options.js'
import { invalidState, ReadyState } from './ready-state.js'
import { decodeText, encodingFor, type StreamDecoder, textDecoderFor } from './text.js'
import type { ResponseHead } from './transport.js'

/** A response's head and body bytes, and the views of them that `responseType` selects. */
export class ResponseData {
	type: XMLHttpRequestResponseType = ''
	readonly #options: Options
	#head: ResponseHead | null = null
	#headers: Record<string, string> = nullPrototypeObject()
	#responseMime: MIMEType | null = null
	#mimeOverride: MIMEType | null = null
	#chunks: Buffer<ArrayBuffer>[] = []
	#bytes: Buffer<ArrayBuffer> | undefined
	#size = 0
	#cached: unknown = undefined
	#xml: Document | null | undefined
	#text = ''
	#textDecoder: StreamDecoder | null = null
	#decodedSize = 0
	#textComplete = false

	constructor(options: Options) {
		this.#options = options
	}

	get head(): ResponseHead | null {
		return this.#head
	}

	set head(head: ResponseHead | null) {
		this.#head = head
		this.#headers = responseHeaders(head?.headers ?? {})
		this.#responseMime = extractMime(head?.headers['content-type'] ?? '')
	}

	/** Response headers without `Set-Cookie` and `Set-Cookie2`. */
	get headers(): Record<string, string> {
		return this.#headers
	}

	overrideMime(mime: string): void {
		this.#mimeOverride = parseMime(mime) ?? new MIMEType('application/octet-stream')
	}

	get size(): number {
		return this.#size
	}

	get bytes(): Buffer<ArrayBuffer> {
		if (this.#bytes === undefined) {
			this.#bytes = Buffer.concat(this.#chunks, this.#size)
			this.#chunks = [this.#bytes]
		}

		return this.#bytes
	}

	set bytes(bytes: Buffer<ArrayBuffer>) {
		this.#resetText()
		this.#bytes = bytes
		this.#chunks = [bytes]
		this.#size = bytes.length
	}

	append(bytes: Buffer<ArrayBuffer>): void {
		this.#chunks.push(bytes)
		this.#bytes = undefined
		this.#size += bytes.length
	}

	reset(): void {
		this.head = null
		this.#chunks = []
		this.#bytes = undefined
		this.#size = 0
		this.#cached = undefined
		this.#xml = undefined
		this.#resetText()
	}

	value(state: ReadyState): unknown {
		if (this.type === '' || this.type === 'text') {
			return this.text(state)
		}

		if (state !== ReadyState.DONE || this.#head === null) {
			return null
		}

		if (this.#cached === undefined) {
			this.#cached = this.#typedValue()
		}

		return this.#cached
	}

	text(state: ReadyState): string {
		if (this.type !== '' && this.type !== 'text') {
			throw invalidState('responseText is only available for text responses')
		}

		if (state < ReadyState.LOADING) {
			return ''
		}

		if (typeof this.#options.textDecoder === 'function') {
			const encoding = this.#encoding(state === ReadyState.DONE)
			return encoding === null ? '' : decodeText(this.bytes, encoding, this.#options)
		}

		return this.#decodeNewText(state === ReadyState.DONE)
	}

	xml(state: ReadyState): Document | null {
		if (this.type !== '' && this.type !== 'document') {
			throw invalidState('responseXML is only available for document responses')
		}

		if (state !== ReadyState.DONE || !this.#hasBody() || !this.#parsesAsDocument()) {
			return null
		}

		if (this.#xml === undefined) {
			this.#xml = this.#parseDocument()
		}

		return this.#xml
	}

	#typedValue(): unknown {
		switch (this.type) {
			case 'arraybuffer':
				return this.#arrayBuffer()
			case 'blob':
				return new Blob(this.#chunks, { type: this.#mime().toString() })
			case 'json':
				return this.#json()
			case 'document':
				return this.xml(ReadyState.DONE)
			default:
				return null
		}
	}

	#arrayBuffer(): ArrayBuffer {
		const { bytes } = this
		return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
			? bytes.buffer
			: new Uint8Array(bytes).buffer
	}

	#json(): unknown {
		try {
			return JSON.parse(new TextDecoder().decode(this.bytes))
		} catch {
			return null
		}
	}

	#hasBody(): boolean {
		return this.#head !== null && !this.#head.nullBody
	}

	#mime(): MIMEType {
		return this.#mimeOverride ?? this.#responseMime ?? defaultMime
	}

	/** XML MIME types always parse; HTML only for `responseType = "document"`. */
	#parsesAsDocument(): boolean {
		const mime = this.#mime()
		return isXmlMime(mime) || (this.type === 'document' && isHtmlMime(mime))
	}

	#parseDocument(): Document | null {
		try {
			const encoding = this.#encoding(true) ?? 'utf-8'
			return this.#options.xmlParser?.(decodeText(this.bytes, encoding, this.#options)) ?? null
		} catch {
			return null
		}
	}

	/** The charset, else the encoding the document declares, else UTF-8; `null` while a declaration may be incomplete. */
	#encoding(final: boolean): string | null {
		const charset =
			this.#mimeOverride?.params.get('charset') ?? this.#responseMime?.params.get('charset')
		if (charset != null && encodingFor(charset) !== null) {
			return charset
		}
		if (!final && this.#mayDeclareXmlEncoding()) {
			return null
		}

		return this.#declaredEncoding() ?? charset ?? 'utf-8'
	}

	#mayDeclareXmlEncoding(): boolean {
		return this.#usesXmlEncoding() && mayDeclareXmlEncoding(this.#leadingBytes(declarationLimit))
	}

	#declaredEncoding(): string | null {
		if (this.#usesXmlEncoding()) {
			return xmlEncoding(this.#leadingBytes(declarationLimit))
		}

		return this.type === 'document' && isHtmlMime(this.#mime())
			? htmlEncoding(this.#leadingBytes(declarationLimit))
			: null
	}

	#usesXmlEncoding(): boolean {
		return this.type !== 'text' && isXmlMime(this.#mime())
	}

	#decodeNewText(final: boolean): string {
		if (this.#textComplete) {
			return this.#text
		}

		this.#textDecoder ??= this.#startTextDecoder(final)
		if (this.#textDecoder === null) {
			return ''
		}

		for (const chunk of this.#chunksFrom(this.#decodedSize)) {
			this.#text += this.#textDecoder.decode(chunk, { stream: true })
		}
		this.#decodedSize = this.#size

		if (final) {
			this.#text += this.#textDecoder.decode()
			this.#textComplete = true
		}

		return this.#text
	}

	#startTextDecoder(final: boolean): StreamDecoder | null {
		const encoding = this.#encoding(final)
		return encoding === null
			? null
			: textDecoderFor(this.#leadingBytes(byteOrderMarkLimit), encoding, final)
	}

	#leadingBytes(limit: number): Buffer {
		const leading: Buffer[] = []
		let length = 0
		for (const chunk of this.#chunks) {
			if (length >= limit) {
				break
			}
			leading.push(chunk.subarray(0, limit - length))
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

	#resetText(): void {
		this.#text = ''
		this.#textDecoder = null
		this.#decodedSize = 0
		this.#textComplete = false
	}
}

const byteOrderMarkLimit = 3

/** The standard's MIME type for a response without a valid `Content-Type`. */
const defaultMime = new MIMEType('text/xml')
