import { expect, it } from 'vitest'
import { extractMime, parseMime, utf8ContentType } from '#lib/mime.js'
import { ResponseData } from '#lib/response.js'
import { decodeText } from '#lib/text.js'

it('parses quoted MIME parameters and rewrites existing charset only', () => {
	expect(utf8ContentType('text/plain; charset="iso-8859-1"; x=ok')).toBe(
		'text/plain;charset=UTF-8;x=ok',
	)
	expect(utf8ContentType('text/plain')).toBe('text/plain')
	expect(utf8ContentType('Text/Plain; Charset="utf-8"; x="a b"')).toBe(
		'Text/Plain; Charset="utf-8"; x="a b"',
	)
	expect(utf8ContentType('text/plain; charset=UTF-8')).toBe('text/plain; charset=UTF-8')
	expect(utf8ContentType('text/plain; charset=utf8')).toBe('text/plain;charset=UTF-8')
	expect(utf8ContentType('invalid')).toBe('invalid')
	expect(parseMime('invalid')).toBeNull()
	expect(decodeText(Buffer.from([0xe9]), 'ISO-8859-1', {})).toBe('é')
})

it('incomplete UTF-8 is withheld while loading and replaced only at end', () => {
	const response = new ResponseData({})
	response.overrideMime('text/plain')
	response.append(Buffer.from([0x61, 0xe2]))

	expect(response.text(3)).toBe('a')
	expect(response.text(4)).toBe('a�')
})

it('HTML parsing requires document response type; XML default remains available', () => {
	const document = { nodeType: 9 } as Document
	const response = new ResponseData({ xmlParser: () => document })
	response.head = {
		url: 'data:,',
		status: 200,
		statusText: 'OK',
		headers: { 'content-type': 'text/html' },
		expectedLength: 0,
		nullBody: false,
	}
	response.bytes = Buffer.from('<html/>')

	expect(response.xml(4)).toBeNull()

	response.type = 'document'

	expect(response.xml(4)).toBe(document)
})

it.each([
	['text/html, text/plain', 'text/plain'],
	['text/plain;charset=gbk, text/plain', 'text/plain;charset=gbk'],
	['text/plain;charset=gbk, text/html', 'text/html'],
	['text/plain;charset=gbk, text/plain;charset=utf-8', 'text/plain;charset=utf-8'],
	['text/plain, */*', 'text/plain'],
	['text/plain, invalid', 'text/plain'],
	['text/plain;x=",text/html"', 'text/plain;x=",text/html"'],
	['\ttext/xml ,', 'text/xml'],
	['', null],
	['invalid, */*', null],
])('extracts the MIME type from Content-Type %j', (contentType, expected) => {
	expect(extractMime(contentType)?.toString() ?? null).toBe(expected)
})

it('uses the extracted Content-Type for the response MIME type and charset', () => {
	const response = new ResponseData({})
	response.head = {
		url: 'data:,',
		status: 200,
		statusText: 'OK',
		headers: { 'content-type': 'text/plain;charset=windows-1252, text/plain' },
		expectedLength: 0,
		nullBody: false,
	}
	response.bytes = Buffer.from([0xe9])

	expect(response.text(4)).toBe('é')

	response.type = 'blob'

	expect((response.value(4) as Blob).type).toBe('text/plain;charset=windows-1252')
})

it.each([
	['text/xml', true],
	['application/xml;charset=utf-8', true],
	['image/svg+xml', true],
	['text/html, application/xml', true],
	['image/xml', false],
	['text/xml+json', false],
	['text/plain', false],
])('parses %j as an XML document: %s', (contentType, parsed) => {
	const document = { nodeType: 9 } as Document
	const response = new ResponseData({ xmlParser: () => document })
	response.head = {
		url: 'data:,',
		status: 200,
		statusText: 'OK',
		headers: { 'content-type': contentType },
		expectedLength: 0,
		nullBody: false,
	}
	response.bytes = Buffer.from('<x/>')

	expect(response.xml(4)).toBe(parsed ? document : null)
})
