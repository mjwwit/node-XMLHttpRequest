import { encodingFor } from './text.js'

/** Bytes to look through for an encoding declaration, as the HTML standard recommends. */
export const declarationLimit = 1024

/** The HTML standard's "prescan a byte stream to determine its encoding", for HTML without a charset. */
export const htmlEncoding = (bytes: Buffer): string | null => {
	const markup = declarationText(bytes)

	return bomlessUTF16(markup) ?? metaEncoding(markup) ?? xmlDeclarationEncoding(markup)
}

/** The encoding an XML document without a charset declares or, for UTF-16, shows in its first bytes. */
export const xmlEncoding = (bytes: Buffer): string | null => {
	const markup = declarationText(bytes)

	return bomlessUTF16(markup) ?? xmlDeclarationEncoding(markup)
}

/** Whether more bytes could still turn `bytes` into a complete XML declaration. */
export const mayDeclareXmlEncoding = (bytes: Buffer): boolean => {
	const markup = declarationText(bytes)
	if (markup.startsWith(xmlDeclarationStart)) {
		return markup.length < declarationLimit && !markup.includes('>')
	}

	return [xmlDeclarationStart, utf16LEStart, utf16BEStart].some(
		(start) => markup.length < start.length && start.startsWith(markup),
	)
}

const xmlDeclarationStart = '<?xml'
const utf16LEStart = '<\0?\0x\0'
const utf16BEStart = '\0<\0?\0x'

const declarationText = (bytes: Buffer): string => bytes.toString('latin1', 0, declarationLimit)

const bomlessUTF16 = (markup: string): string | null => {
	if (markup.startsWith(utf16LEStart)) {
		return 'utf-16le'
	}

	return markup.startsWith(utf16BEStart) ? 'utf-16be' : null
}

const xmlDeclarationEncoding = (markup: string): string | null => {
	const end = markup.indexOf('>')
	if (!markup.startsWith(xmlDeclarationStart) || end === -1) {
		return null
	}

	const label = /encoding[\0- ]*=[\0- ]*(["'])([^\0- ]*?)\1/.exec(markup.slice(0, end))?.[2]
	return label === undefined ? null : asciiCompatibleEncoding(label)
}

const metaEncoding = (markup: string): string | null => {
	let position = 0
	while ((position = markup.indexOf('<', position)) !== -1) {
		const tag = markup.slice(position, position + '<meta/'.length)

		if (tag.startsWith('<!--')) {
			position = endOf(markup, '-->', position + '<!'.length)
		} else if (/^<\/?[a-z]/i.test(tag)) {
			const isMeta = /^<meta[\t\n\f\r /]/i.test(tag)
			const nameEnd = isMeta ? position + '<meta'.length : tagNameEnd(markup, position)
			const { attributes, closed, end } = readAttributes(markup, nameEnd)
			const encoding = isMeta && closed ? encodingFromMeta(attributes) : null
			if (encoding !== null) {
				return encoding
			}
			position = end
		} else if (/^<[!/?]/.test(tag)) {
			position = endOf(markup, '>', position)
		} else {
			position++
		}
	}

	return null
}

const tagNameEnd = (markup: string, start: number): number => {
	const length = markup.slice(start).search(/[\t\n\f\r >]/)
	return length === -1 ? markup.length : start + length
}

const endOf = (markup: string, terminator: string, from: number): number => {
	const index = markup.indexOf(terminator, from)
	return index === -1 ? markup.length : index + terminator.length
}

interface TagAttributes {
	attributes: Map<string, string>
	/** Whether the tag's `>` is within the markup. */
	closed: boolean
	end: number
}

const readAttributes = (markup: string, start: number): TagAttributes => {
	const attributes = new Map<string, string>()
	let end = start
	for (let match = matchAt(attributePattern, markup, end); match;) {
		const name = match.groups?.['name']?.toLowerCase() ?? ''
		if (!attributes.has(name)) {
			attributes.set(name, matchedValue(match.groups))
		}
		end += match[0].length
		match = matchAt(attributePattern, markup, end)
	}

	return { attributes, closed: markup.includes('>', end), end: endOf(markup, '>', end) }
}

const space = String.raw`[\t\n\f\r ]`
const quoted = String.raw`"(?<double>[^"]*)(?:"|$)|'(?<single>[^']*)(?:'|$)`
const attributeName = String.raw`(?<name>[^\t\n\f\r />][^\t\n\f\r />=]*)`
const attributeValue = String.raw`${quoted}|(?<unquoted>[^\t\n\f\r >"'][^\t\n\f\r >]*)`

/** A name with an optional value. A quote that never closes runs to the end of the markup. */
const attributePattern = new RegExp(
	`(?:${space}|/)*${attributeName}(?:${space}*=${space}*(?:${attributeValue})?)?`,
	'y',
)

const matchAt = (pattern: RegExp, text: string, position: number): RegExpExecArray | null => {
	pattern.lastIndex = position
	return pattern.exec(text)
}

/** The value of `charset=…` within a `content` attribute. */
const contentCharsetPattern = new RegExp(
	`charset${space}*=${space}*(?:"(?<double>[^"]*)"|'(?<single>[^']*)'|(?<unquoted>[^\\t\\n\\f\\r ;"'][^\\t\\n\\f\\r ;]*))`,
	'i',
)

const matchedValue = (groups: Record<string, string | undefined> = {}): string =>
	groups['double'] ?? groups['single'] ?? groups['unquoted'] ?? ''

const encodingFromMeta = (attributes: Map<string, string>): string | null => {
	const charset = attributes.get('charset')
	if (charset !== undefined) {
		return metaCharset(charset)
	}

	if (attributes.get('http-equiv')?.toLowerCase() !== 'content-type') {
		return null
	}

	return metaCharset(
		matchedValue(contentCharsetPattern.exec(attributes.get('content') ?? '')?.groups),
	)
}

const metaCharset = (label: string): string | null => {
	const encoding = asciiCompatibleEncoding(label)
	return encoding === 'x-user-defined' ? 'windows-1252' : encoding
}

/** A declaration that reads as ASCII can't be UTF-16, so the standard takes that label to mean UTF-8. */
const asciiCompatibleEncoding = (label: string): string | null => {
	const encoding = encodingFor(label)
	return encoding === 'utf-16le' || encoding === 'utf-16be' ? 'utf-8' : encoding
}
