import { expect, it } from 'vitest'
import { decodeText, extractBody } from '#lib/body.js'
import { ResponseData } from '#lib/response.js'

it.each([
	['UTF-8', 'efbbbfc3a9'],
	['UTF-16LE', 'fffee900'],
	['UTF-16BE', 'feff00e9'],
])('detects split %s BOMs while loading', (_encoding, hex) => {
	const response = new ResponseData({})
	response.mimeOverride = 'text/plain;charset=windows-1252'
	const bytes = Buffer.from(hex, 'hex')

	for (const byte of bytes) {
		response.append(Buffer.from([byte]))

		expect(response.text(3)).toBe(response.size === bytes.length ? 'é' : '')
	}

	expect(response.text(4)).toBe('é')
})

it.each(['ef', 'efbb', 'ff', 'fe'])('withholds incomplete BOM %s until final decoding', (hex) => {
	const bytes = Buffer.from(hex, 'hex')

	expect(decodeText(bytes, 'windows-1252', {}, false)).toBe('')
	expect(decodeText(bytes, 'windows-1252', {})).toBe(new TextDecoder('windows-1252').decode(bytes))
})

it('preserves BOM-like content after the initial BOM or ordinary text', () => {
	expect(decodeText(Buffer.from('efbbbfefbbbf41', 'hex'), 'windows-1252', {})).toBe('\uFEFFA')
	expect(decodeText(Buffer.from('41efbbbf', 'hex'), 'windows-1252', {})).toBe('Aï»¿')
	expect(decodeText(Buffer.from('ef41', 'hex'), 'windows-1252', {}, false)).toBe('ïA')
})

it.each([
	'replacement',
	'ISO-2022-KR',
	' hz-gb-2312 ',
	'csiso2022kr',
	'iso-2022-cn',
	'iso-2022-cn-ext',
])('decodes the %s label with the replacement decoder', (label) => {
	expect(decodeText(Buffer.from('secret'), label, {})).toBe('\uFFFD')
	expect(decodeText(Buffer.alloc(0), label, {})).toBe('')
})

it('emits a single replacement character across streamed chunks', () => {
	const response = new ResponseData({})
	response.mimeOverride = 'text/plain;charset=iso-2022-kr'

	response.append(Buffer.from('se'))
	expect(response.text(3)).toBe('\uFFFD')

	response.append(Buffer.from('cret'))
	expect(response.text(4)).toBe('\uFFFD')
})

it('lets a byte order mark override a replacement charset', () => {
	expect(decodeText(Buffer.from('efbbbf41', 'hex'), 'iso-2022-kr', {})).toBe('A')
})

it('encodes FormData byte-for-byte like fetch', async () => {
	const form = new FormData()
	form.append('plain', 'value')
	form.append('line\nbreaks"\r', 'a\nb\rc\r\nd')
	form.append('file', new Blob(['contents'], { type: 'text/plain' }), 'quote"\nname.txt')
	form.append('untyped', new Blob([new Uint8Array([0, 255])]))
	form.append('unnamed', new File(['x'], ''))
	form.append('unicode ✓', '✓')

	const body = extractBody(form, {}).content as Blob
	const expected = new Response(form)

	expect(body.type).toMatch(/^multipart\/form-data; boundary=/)
	expect(await multipartText(body)).toBe(await multipartText(expected))
})

const multipartText = async (body: Blob | Response): Promise<string> => {
	const text = await body.text()
	const boundary = text.slice(2, text.indexOf('\r\n'))
	return text.replaceAll(boundary, 'BOUNDARY')
}
