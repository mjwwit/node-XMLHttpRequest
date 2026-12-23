import { expect, it } from 'vitest'
import { ResponseData } from '#lib/response.js'
import { decodeText } from '#lib/text.js'

it.each([
	['UTF-8', 'efbbbfc3a9'],
	['UTF-16LE', 'fffee900'],
	['UTF-16BE', 'feff00e9'],
])('detects split %s BOMs while loading', (_encoding, hex) => {
	const response = new ResponseData({})
	response.overrideMime('text/plain;charset=windows-1252')
	const bytes = Buffer.from(hex, 'hex')

	for (const byte of bytes) {
		response.append(Buffer.from([byte]))

		expect(response.text(3)).toBe(response.size === bytes.length ? 'é' : '')
	}

	expect(response.text(4)).toBe('é')
})

it.each(['ef', 'efbb', 'ff', 'fe'])('withholds incomplete BOM %s until final decoding', (hex) => {
	const bytes = Buffer.from(hex, 'hex')

	const response = new ResponseData({})
	response.overrideMime('text/plain;charset=windows-1252')
	response.append(bytes)

	expect(response.text(3)).toBe('')
	expect(response.text(4)).toBe(new TextDecoder('windows-1252').decode(bytes))
})

it('preserves BOM-like content after the initial BOM or ordinary text', () => {
	expect(decodeText(Buffer.from('efbbbfefbbbf41', 'hex'), 'windows-1252', {})).toBe('\uFEFFA')
	expect(decodeText(Buffer.from('41efbbbf', 'hex'), 'windows-1252', {})).toBe('Aï»¿')
	expect(decodeText(Buffer.from('ef41', 'hex'), 'windows-1252', {})).toBe('ïA')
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
	response.overrideMime('text/plain;charset=iso-2022-kr')

	response.append(Buffer.from('se'))
	expect(response.text(3)).toBe('\uFFFD')

	response.append(Buffer.from('cret'))
	expect(response.text(4)).toBe('\uFFFD')
})

it('lets a byte order mark override a replacement charset', () => {
	expect(decodeText(Buffer.from('efbbbf41', 'hex'), 'iso-2022-kr', {})).toBe('A')
})
