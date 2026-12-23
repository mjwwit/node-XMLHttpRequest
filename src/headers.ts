import { validateHeaderName, validateHeaderValue } from 'node:http'
import { nullPrototypeObject } from './null-prototype.js'
import { trimCharacters } from './trim.js'

export const toByteString = (value: string): string => {
	const string = `${value}`
	if (/[\u0100-\uffff]/.test(string)) {
		throw new TypeError(`Cannot convert ${JSON.stringify(string)} to a ByteString`)
	}

	return string
}

export const normalizeHeaderValue = (value: string): string => {
	return trimCharacters(value, '\t\n\r ')
}

export const validateHeader = (name: string, value: string): void => {
	try {
		validateHeaderName(name)
		validateHeaderValue(name, value)
	} catch {
		throw new DOMException('Invalid HTTP header', 'SyntaxError')
	}
}

const forbidden = new Set([
	'accept-charset',
	'accept-encoding',
	'access-control-request-headers',
	'access-control-request-method',
	'connection',
	'content-length',
	'cookie',
	'cookie2',
	'date',
	'dnt',
	'expect',
	'host',
	'keep-alive',
	'origin',
	'referer',
	'set-cookie',
	'te',
	'trailer',
	'transfer-encoding',
	'upgrade',
	'via',
])

export const forbiddenHeader = (name: string, value: string): boolean => {
	return (
		forbidden.has(name) ||
		name.startsWith('sec-') ||
		name.startsWith('proxy-') ||
		(['x-http-method', 'x-http-method-override', 'x-method-override'].includes(name) &&
			value.split(',').some((method) => isForbiddenMethod(method.trim())))
	)
}

/** Headers that delimit the body. A wrong value would corrupt the next request on the connection, so only the transport sets them. */
export const isFramingHeader = (name: string): boolean => {
	return name === 'content-length' || name === 'transfer-encoding'
}

export const isForbiddenMethod = (method: string): boolean => {
	return /^(CONNECT|TRACE|TRACK)$/i.test(method)
}

export const responseHeaders = (headers: Record<string, string>): Record<string, string> => {
	return nullPrototypeObject<Record<string, string>>(
		Object.fromEntries(
			Object.entries(headers).filter(([name]) => !['set-cookie', 'set-cookie2'].includes(name)),
		),
	)
}
