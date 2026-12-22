import { randomUUID } from 'node:crypto'
import type { Options } from './options.js'

export interface ExtractedBody {
	content: Uint8Array<ArrayBuffer> | Blob | null
	length: number
	contentType: string | null
	forceUTF8: boolean
}

export const noBody: ExtractedBody = Object.freeze({
	content: null,
	length: 0,
	contentType: null,
	forceUTF8: false,
})

export const extractBody = (
	body: Document | XMLHttpRequestBodyInit | null | undefined,
	options: Options,
): ExtractedBody => {
	if (body == null) {
		return noBody
	}

	if (typeof body === 'string') {
		return utf8Text(body, 'text/plain;charset=UTF-8', true)
	}

	if (body instanceof Blob) {
		return blobBody(body)
	}

	if (body instanceof FormData) {
		return blobBody(multipartBody(body))
	}

	if (body instanceof URLSearchParams) {
		return utf8Text(body.toString(), 'application/x-www-form-urlencoded;charset=UTF-8', false)
	}

	if (body instanceof ArrayBuffer) {
		return bytesBody(new Uint8Array(body.slice(0)))
	}

	if (ArrayBuffer.isView(body)) {
		return bytesBody(new Uint8Array(new Uint8Array(body.buffer, body.byteOffset, body.byteLength)))
	}

	if (typeof body === 'object' && 'nodeType' in body && body.nodeType === 9) {
		if (!options.documentSerializer) {
			throw new TypeError('send(Document) requires documentSerializer')
		}

		const contentType =
			body.contentType === 'text/html' ? 'text/html;charset=UTF-8' : 'application/xml;charset=UTF-8'
		return utf8Text(options.documentSerializer(body), contentType, true)
	}

	return utf8Text(String(body as unknown), 'text/plain;charset=UTF-8', true)
}

export const decodeText = (
	bytes: Buffer,
	encoding: string,
	options: Options,
	final = true,
): string => {
	if (typeof options.textDecoder === 'function') {
		return options.textDecoder(bytes, encoding)
	}

	return textDecoderFor(bytes, encoding, final)?.decode(bytes, { stream: !final }) ?? ''
}

export type StreamDecoder = Pick<TextDecoder, 'decode'>

/** Picks a decoder from a byte order mark or the charset; `null` while a partial mark is still undecided. */
export const textDecoderFor = (
	leadingBytes: Buffer,
	encoding: string,
	final: boolean,
): StreamDecoder | null => {
	const detectedEncoding = sniffTextEncoding(leadingBytes, encoding, final)
	if (detectedEncoding === null) {
		return null
	}

	if (isReplacementLabel(detectedEncoding)) {
		return new ReplacementDecoder()
	}

	try {
		return new TextDecoder(detectedEncoding)
	} catch {
		return new TextDecoder()
	}
}

const replacementLabels = new Set([
	'csiso2022kr',
	'hz-gb-2312',
	'iso-2022-cn',
	'iso-2022-cn-ext',
	'iso-2022-kr',
	'replacement',
])

const isReplacementLabel = (label: string): boolean =>
	replacementLabels.has(label.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '').toLowerCase())

/** The Encoding spec's replacement decoder: any input becomes a single U+FFFD. */
class ReplacementDecoder implements StreamDecoder {
	#emitted = false

	decode(input?: AllowSharedBufferSource): string {
		if (this.#emitted || input === undefined || input.byteLength === 0) {
			return ''
		}

		this.#emitted = true
		return '\uFFFD'
	}
}

const sniffTextEncoding = (bytes: Buffer, fallback: string, final: boolean): string | null => {
	const first = bytes[0]
	const second = bytes[1]

	if (first === 0xef && second === 0xbb && bytes[2] === 0xbf) {
		return 'utf-8'
	}

	if (first === 0xff && second === 0xfe) {
		return 'utf-16le'
	}

	if (first === 0xfe && second === 0xff) {
		return 'utf-16be'
	}

	if (
		!final &&
		((bytes.length === 1 && (first === 0xef || first === 0xff || first === 0xfe)) ||
			(bytes.length === 2 && first === 0xef && second === 0xbb))
	) {
		return null
	}

	return fallback
}

/** Encodes like `new Response(form)`, but keeps file entries as lazy Blob parts instead of reading them into memory. */
const multipartBody = (form: FormData): Blob => {
	const boundary = `----formdata-${randomUUID()}`
	const parts: BlobPart[] = []

	for (const [name, value] of form) {
		parts.push(`--${boundary}\r\nContent-Disposition: form-data; name="${escapeFieldName(name)}"`)

		if (typeof value === 'string') {
			parts.push(`\r\n\r\n${normalizeLineBreaks(value)}\r\n`)
		} else {
			const filename = value.name ? `; filename="${escapeQuoted(value.name)}"` : ''
			const contentType = value.type || 'application/octet-stream'
			parts.push(`${filename}\r\nContent-Type: ${contentType}\r\n\r\n`, value, '\r\n')
		}
	}
	parts.push(`--${boundary}--\r\n`)

	return new Blob(parts, { type: `multipart/form-data; boundary=${boundary}` })
}

const escapeFieldName = (name: string): string => escapeQuoted(normalizeLineBreaks(name))

const escapeQuoted = (value: string): string =>
	value.replaceAll('\n', '%0A').replaceAll('\r', '%0D').replaceAll('"', '%22')

const normalizeLineBreaks = (value: string): string => value.replace(/\r?\n|\r/g, '\r\n')

const utf8Text = (text: string, contentType: string, forceUTF8: boolean): ExtractedBody => {
	const content = new TextEncoder().encode(text)
	return { content, length: content.byteLength, contentType, forceUTF8 }
}

const bytesBody = (content: Uint8Array<ArrayBuffer>): ExtractedBody => {
	return { content, length: content.byteLength, contentType: null, forceUTF8: false }
}

const blobBody = (content: Blob): ExtractedBody => {
	return { content, length: content.size, contentType: content.type || null, forceUTF8: false }
}
