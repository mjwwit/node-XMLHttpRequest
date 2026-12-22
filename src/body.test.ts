import { expect, it } from 'vitest'
import { extractBody } from '#lib/body.js'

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
