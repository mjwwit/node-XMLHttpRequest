import type { Options } from './options.js'
import { trimCharacters } from './trim.js'

/** Decodes complete text, with the `textDecoder` option if there is one. */
export const decodeText = (bytes: Buffer, encoding: string, options: Options): string => {
	if (typeof options.textDecoder === 'function') {
		return options.textDecoder(bytes, encoding)
	}

	return textDecoderFor(bytes, encoding, true)?.decode(bytes) ?? ''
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

	const supportedEncoding = encodingFor(detectedEncoding) ?? 'utf-8'
	return supportedEncoding === 'replacement'
		? new ReplacementDecoder()
		: new TextDecoder(supportedEncoding)
}

/** The Encoding spec's "get an encoding": the lowercase encoding name for a label, or `null` for an unknown one. */
export const encodingFor = (label: string): string | null => {
	if (isReplacementLabel(label)) {
		return 'replacement'
	}

	try {
		return new TextDecoder(label).encoding
	} catch {
		return null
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
	replacementLabels.has(trimCharacters(label, '\t\n\f\r ').toLowerCase())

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
