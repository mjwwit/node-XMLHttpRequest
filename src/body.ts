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

export type RequestBody = Document | XMLHttpRequestBodyInit | null | undefined

/** Converts `send()`'s argument as Web IDL does: before anything else, and to a string if it is no other body type. */
export const convertBody = (body: unknown): RequestBody => {
	if (isSharedMemory(body)) {
		throw new TypeError('A request body cannot use a SharedArrayBuffer')
	}

	return isBodyObject(body) || body == null ? body : coerceToString(body)
}

export const extractBody = (body: RequestBody, options: Options): ExtractedBody => {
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

	if (!options.documentSerializer) {
		throw new TypeError('send(Document) requires documentSerializer')
	}

	const contentType =
		body.contentType === 'text/html' ? 'text/html;charset=UTF-8' : 'application/xml;charset=UTF-8'
	return utf8Text(options.documentSerializer(body), contentType, true)
}

const coerceToString = (value: unknown): string => String(value)

const isSharedMemory = (body: unknown): boolean => {
	return (ArrayBuffer.isView(body) ? body.buffer : body) instanceof SharedArrayBuffer
}

const isBodyObject = (body: unknown): body is Exclude<RequestBody, string | null | undefined> => {
	return (
		body instanceof Blob ||
		body instanceof FormData ||
		body instanceof URLSearchParams ||
		body instanceof ArrayBuffer ||
		ArrayBuffer.isView(body) ||
		isDocument(body)
	)
}

const isDocument = (body: unknown): body is Document => {
	return typeof body === 'object' && body !== null && 'nodeType' in body && body.nodeType === 9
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
