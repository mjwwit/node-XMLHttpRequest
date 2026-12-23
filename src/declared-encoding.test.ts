import { describe, expect, it } from 'vitest'
import { htmlEncoding, xmlEncoding } from '#lib/declared-encoding.js'
import { ResponseData } from '#lib/response.js'

const responseWith = (contentType: string, body: Buffer): ResponseData => {
	const response = new ResponseData({ xmlParser: (text) => text as unknown as Document })
	response.head = {
		url: '',
		status: 200,
		statusText: '',
		headers: contentType === '' ? {} : { 'content-type': contentType },
		expectedLength: 0,
		nullBody: false,
	}
	response.append(body as Buffer<ArrayBuffer>)

	return response
}

const latin1XML = Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><a>é</a>', 'latin1')

describe('xmlEncoding', () => {
	it.each([
		['<?xml version="1.0" encoding="ISO-8859-1"?>', 'windows-1252'],
		["<?xml version='1.0' encoding = 'shift_jis'?>", 'shift_jis'],
		['<?xml version="1.0" encoding="UTF-16"?>', 'utf-8'],
		['<?xml version="1.0" encoding="unknown"?>', null],
		['<?xml version="1.0"?><a encoding="latin1"/>', null],
		['<?xml version="1.0" encoding="latin1"', null],
		[' <?xml version="1.0" encoding="latin1"?>', null],
		['<a/>', null],
	])('reads %s as %s', (markup, encoding) => {
		expect(xmlEncoding(Buffer.from(markup))).toBe(encoding)
	})

	it('recognizes UTF-16 without a byte order mark', () => {
		const littleEndian = Buffer.from('<?xml version="1.0"?>', 'utf16le')

		expect(xmlEncoding(littleEndian)).toBe('utf-16le')
		expect(xmlEncoding(Buffer.from(littleEndian).swap16())).toBe('utf-16be')
	})
})

describe('htmlEncoding', () => {
	it.each([
		['<meta charset="latin1">', 'windows-1252'],
		['<!DOCTYPE html><html lang="en"><META CharSet=shift_jis >', 'shift_jis'],
		['<meta/charset=latin1>', 'windows-1252'],
		['<meta http-equiv="Content-Type" content="text/html; charset=euc-kr">', 'euc-kr'],
		['<meta content="text/html; charset=euc-kr">', null],
		['<meta charset="utf-16le">', 'utf-8'],
		['<meta charset="x-user-defined">', 'windows-1252'],
		['<meta charset="unknown"><meta charset="latin1">', 'windows-1252'],
		['<!-- <meta charset="latin1"> --><meta charset="euc-kr">', 'euc-kr'],
		['<a title="<meta charset=latin1>">', null],
		['<meta charset="latin1"', null],
		['<meta charset="latin1>', null],
		['<?xml version="1.0" encoding="latin1"?><html>', 'windows-1252'],
		['a < b', null],
		['<'.repeat(2000), null],
		[' '.repeat(1024) + '<meta charset="latin1">', null],
	])('reads %s as %s', (markup, encoding) => {
		expect(htmlEncoding(Buffer.from(markup))).toBe(encoding)
	})
})

describe('response encoding precedence', () => {
	it.each([
		['the declaration without a charset', 'text/xml', latin1XML, 'é'],
		['the declaration without a Content-Type', '', latin1XML, 'é'],
		['the declaration with an unknown charset', 'text/xml;charset=unknown', latin1XML, 'é'],
		['the charset over the declaration', 'text/xml;charset=utf-8', latin1XML, '\uFFFD'],
		[
			'the byte order mark over both',
			'text/xml;charset=latin1',
			Buffer.from('\uFEFF<?xml version="1.0" encoding="latin1"?><a>é</a>'),
			'é',
		],
		['UTF-8 for other types', 'text/plain', latin1XML, '\uFFFD'],
	])('uses %s', (_, contentType, body, text) => {
		expect(responseWith(contentType, body).text(4)).toContain(`<a>${text}</a>`)
	})

	it('ignores the declaration for responseType "text"', () => {
		const response = responseWith('text/xml', latin1XML)
		response.type = 'text'

		expect(response.text(4)).toContain('\uFFFD')
	})

	it('decodes XML and HTML documents with their declared encoding', () => {
		const html = responseWith('text/html', Buffer.from('<meta charset=latin1>é', 'latin1'))
		html.type = 'document'
		const xml = responseWith('text/xml', latin1XML)
		xml.type = 'document'

		expect(html.xml(4)).toBe('<meta charset=latin1>é')
		expect(xml.xml(4)).toContain('<a>é</a>')
	})

	it('withholds text while an XML declaration is incomplete', () => {
		const response = responseWith('text/xml', Buffer.alloc(0))
		const declarationEnd = latin1XML.indexOf('>')

		for (const [index, byte] of latin1XML.entries()) {
			response.append(Buffer.from([byte]))

			expect(response.text(3)).toBe(
				index < declarationEnd ? '' : latin1XML.toString('latin1', 0, index + 1),
			)
		}
	})
})
