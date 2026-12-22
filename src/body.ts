import { randomUUID } from 'node:crypto'
import type { Options } from './options.js'

export interface TextBody {
	text: string
	contentType: string
	forceUTF8: boolean
}

export type Body = string | Uint8Array<ArrayBuffer> | Blob | TextBody | null

export interface EncodedBody {
	content: Uint8Array<ArrayBuffer> | Blob | null
	contentType: string | null
	forceUTF8?: boolean
}

export const prepareBody = (
	body: Document | XMLHttpRequestBodyInit | null | undefined,
	options: Options,
): Body => {
	if (body == null) {
		return null
	}

	if (typeof body === 'string' || body instanceof Blob) {
		return body
	}

	if (body instanceof FormData) {
		return multipartBody(body)
	}

	if (body instanceof URLSearchParams) {
		return {
			text: body.toString(),
			contentType: 'application/x-www-form-urlencoded;charset=UTF-8',
			forceUTF8: false,
		}
	}

	if (body instanceof ArrayBuffer) {
		return new Uint8Array(body.slice(0))
	}

	if (ArrayBuffer.isView(body)) {
		return new Uint8Array(new Uint8Array(body.buffer, body.byteOffset, body.byteLength))
	}

	if (typeof body === 'object' && 'nodeType' in body && body.nodeType === 9) {
		if (!options.documentSerializer) {
			throw new TypeError('send(Document) requires documentSerializer')
		}

		return {
			text: options.documentSerializer(body),
			contentType:
				body.contentType === 'text/html'
					? 'text/html;charset=UTF-8'
					: 'application/xml;charset=UTF-8',
			forceUTF8: true,
		}
	}

	return String(body as unknown)
}

export const encodeBody = (body: Body): EncodedBody => {
	if (body === null) {
		return { content: null, contentType: null }
	}

	if (typeof body === 'string') {
		return {
			content: new TextEncoder().encode(body),
			contentType: 'text/plain;charset=UTF-8',
			forceUTF8: true,
		}
	}

	if (body instanceof Uint8Array) {
		return { content: body, contentType: null }
	}

	if (body instanceof Blob) {
		return { content: body, contentType: body.type || null }
	}

	return {
		content: new TextEncoder().encode(body.text),
		contentType: body.contentType,
		forceUTF8: body.forceUTF8,
	}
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

/** Picks a decoder from a byte order mark or the charset; `null` while a partial mark is still undecided. */
export const textDecoderFor = (
	leadingBytes: Buffer,
	encoding: string,
	final: boolean,
): TextDecoder | null => {
	const detectedEncoding = sniffTextEncoding(leadingBytes, encoding, final)
	if (detectedEncoding === null) {
		return null
	}

	try {
		return new TextDecoder(detectedEncoding)
	} catch {
		return new TextDecoder()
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
