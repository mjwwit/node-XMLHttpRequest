import { MIMEType } from 'node:util'
import { trimCharacters } from './trim.js'

export const parseMime = (value: string): MIMEType | null => {
	try {
		return new MIMEType(value)
	} catch {
		return null
	}
}

/** Fetch's "extract a MIME type" for a combined `Content-Type` value: the last valid type wins and keeps an earlier charset for the same essence. */
export const extractMime = (contentType: string): MIMEType | null => {
	let mime: MIMEType | null = null
	let charset: string | null = null

	for (const value of splitHeaderValue(contentType)) {
		const candidate = parseMime(value)
		if (candidate === null || candidate.essence === '*/*') {
			continue
		}

		if (candidate.essence !== mime?.essence) {
			charset = candidate.params.get('charset')
		} else if (!candidate.params.has('charset') && charset !== null) {
			candidate.params.set('charset', charset)
		}
		mime = candidate
	}

	return mime
}

export const isHtmlMime = (mime: MIMEType): boolean => mime.essence === 'text/html'

export const isXmlMime = (mime: MIMEType): boolean =>
	mime.subtype.endsWith('+xml') || mime.essence === 'text/xml' || mime.essence === 'application/xml'

export const utf8ContentType = (value: string): string => {
	const mime = parseMime(value)

	const charset = mime?.params.get('charset')
	if (!mime || charset == null || charset.toLowerCase() === 'utf-8') {
		return value
	}

	mime.params.set('charset', 'UTF-8')
	return mime.toString()
}

const splitHeaderValue = (value: string): string[] => {
	const values: string[] = []
	let current = ''
	let quoted = false
	let escaped = false

	for (const char of value) {
		if (char === ',' && !quoted) {
			values.push(trimTabsAndSpaces(current))
			current = ''
			continue
		}

		current += char
		if (escaped) {
			escaped = false
		} else if (quoted && char === '\\') {
			escaped = true
		} else if (char === '"') {
			quoted = !quoted
		}
	}
	values.push(trimTabsAndSpaces(current))

	return values
}

const trimTabsAndSpaces = (value: string): string => trimCharacters(value, '\t ')
