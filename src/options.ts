import type { RequestOptions } from 'node:https'
import { nullPrototypeObject } from './null-prototype.js'

/**
 * Node-specific XHR options. TLS fields use Node's HTTPS request option types.
 * Custom `agent` instances are supported only for asynchronous requests.
 * Parser, serializer and decoder hooks run on the calling thread, including for synchronous requests.
 */
export interface Options extends Pick<RequestOptions, TLSOptionKey | 'agent'> {
	/** Unrefs request sockets and timeout timers so they do not keep the process alive. Defaults to `false`. */
	autoUnref?: boolean

	/** Allows GET requests to read regular files from local `file:` URLs. Defaults to `false`. */
	allowFileSystemResources?: boolean

	/**
	 * Follows all redirects, all except HTTPS to HTTP downgrades, or none.
	 * Unfollowed redirects are returned as responses; refused downgrades fail with a network error. Defaults to `"all"`.
	 */
	followRedirects?: 'all' | 'no-downgrade' | 'none'

	/** Maximum number of HTTP redirects to follow. Defaults to `20`. */
	maxRedirects?: number

	/** Maximum response body size in decoded bytes; larger responses fail with a network error. Defaults to `Infinity`. */
	maxResponseSize?: number

	/** `"warn"` allows synchronous requests and emits one `DeprecationWarning` (code `XHR_SYNC`) per process; `"enabled"` allows them silently; `"disabled"` rejects them. Defaults to `"warn"`. */
	syncPolicy?: 'warn' | 'enabled' | 'disabled'

	/** Allows otherwise forbidden request headers, except `Content-Length` and `Transfer-Encoding`. Defaults to `false`. */
	disableHeaderCheck?: boolean

	/** Base URL for relative request URLs; does not establish a browser security origin. */
	origin?: string

	/** Parses XML/HTML response text into a Document. Without a parser, document responses return `null`. */
	xmlParser?: ((text: string) => Document | null) | null

	/** Serializes Document request bodies. Required when calling `send(Document)`. */
	documentSerializer?: (document: Document) => string

	/** Decodes response bytes using the selected charset. Defaults to `TextDecoder`, with UTF-8 fallback. */
	textDecoder?: ((buffer: Buffer, encoding: string) => string) | null
}

/** Options after `normalizeOptions`: every option with a default is present and valid. */
export type NormalizedOptions = Options & Required<Pick<Options, keyof typeof defaults>>

export const tlsOptionKeys = [
	'pfx',
	'key',
	'passphrase',
	'cert',
	'ca',
	'ciphers',
	'rejectUnauthorized',
] as const satisfies readonly (keyof RequestOptions)[]

export type TLSOptionKey = (typeof tlsOptionKeys)[number]

/** Applies the defaults. Throws a `TypeError` for an invalid value, so that a mistake never disables a protection. */
export const normalizeOptions = (options: Options): NormalizedOptions => {
	const given = pickOptions(options, optionKeys)
	for (const [key, { isValid, expected }] of Object.entries(validators)) {
		const value: unknown = given[key as keyof typeof validators]
		if (value !== undefined && !isValid(value)) {
			throw new TypeError(`Invalid option ${key}: expected ${expected}`)
		}
	}

	const result = nullPrototypeObject<NormalizedOptions>(defaults, given)
	result.rejectUnauthorized ??= defaults.rejectUnauthorized
	result.allowFileSystemResources ??= defaults.allowFileSystemResources
	result.followRedirects ??= defaults.followRedirects
	result.maxRedirects ??= defaults.maxRedirects
	result.maxResponseSize ??= defaults.maxResponseSize
	result.syncPolicy ??= defaults.syncPolicy

	return result
}

/** Copies the own properties of `options` that `keys` lists. */
export const pickOptions = <Source extends object, Key extends keyof Source>(
	options: Source,
	keys: readonly Key[],
): Pick<Source, Key> => {
	return Object.fromEntries(
		keys.filter((key) => Object.hasOwn(options, key)).map((key) => [key, options[key]]),
	) as Pick<Source, Key>
}

const defaults = {
	rejectUnauthorized: true,
	allowFileSystemResources: false,
	followRedirects: 'all',
	maxRedirects: 20,
	maxResponseSize: Infinity,
	syncPolicy: 'warn',
} as const satisfies Options

const optionKeys = [
	...tlsOptionKeys,
	'agent',
	'autoUnref',
	'allowFileSystemResources',
	'followRedirects',
	'maxRedirects',
	'maxResponseSize',
	'syncPolicy',
	'disableHeaderCheck',
	'origin',
	'xmlParser',
	'documentSerializer',
	'textDecoder',
] as const satisfies readonly (keyof Options)[]

interface Validator {
	isValid: (value: unknown) => boolean
	expected: string
}

const oneOf = <Value extends string>(...values: Value[]): Validator => ({
	isValid: (value) => (values as unknown[]).includes(value),
	expected: values.map((value) => `"${value}"`).join(', '),
})

const optionalBoolean: Validator = {
	isValid: (value) => value === null || typeof value === 'boolean',
	expected: 'a boolean',
}

const validators = {
	rejectUnauthorized: optionalBoolean,
	allowFileSystemResources: optionalBoolean,
	disableHeaderCheck: optionalBoolean,
	autoUnref: optionalBoolean,
	followRedirects: oneOf<NormalizedOptions['followRedirects']>('all', 'no-downgrade', 'none'),
	syncPolicy: oneOf<NormalizedOptions['syncPolicy']>('warn', 'enabled', 'disabled'),
	maxRedirects: {
		isValid: (value) => Number.isSafeInteger(value) && Number(value) >= 0,
		expected: 'a non-negative integer',
	},
	maxResponseSize: {
		isValid: (value) => typeof value === 'number' && value >= 0,
		expected: 'a non-negative number',
	},
} satisfies Partial<Record<keyof Options, Validator>>
