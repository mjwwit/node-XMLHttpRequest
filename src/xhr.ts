/**
 * API documentation adapted from TypeScript 7.0.2's lib.dom.d.ts.
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Documentation licensed under Apache-2.0; see licenses/TypeScript.txt.
 * Modified to describe this implementation's Node-specific APIs and behavior.
 */
import { getEventListeners } from 'node:events'
import { convertBody, extractBody, type RequestBody } from './body.js'
import { publishError } from './diagnostics.js'
import { type EventHandler, fireProgressEvent, RequestEventTarget } from './events.js'
import {
	forbiddenHeader,
	isForbiddenMethod,
	isFramingHeader,
	normalizeHeaderValue,
	toByteString,
	validateHeader,
} from './headers.js'
import { nullPrototypeObject } from './null-prototype.js'
import { type NormalizedOptions, normalizeOptions, type Options } from './options.js'
import { invalidState, ReadyState } from './ready-state.js'
import { ResponseData } from './response.js'
import { performSync } from './sync.js'
import { maxTimerDelay } from './timers.js'
import { performRequest, type RequestData, type ResponseHead, type Result } from './transport.js'
import { isHttpURL } from './url.js'

/**
 * **`XMLHttpRequest`** (XHR) objects are used to interact with servers and retrieve data from a URL.
 *
 * This Node implementation supports HTTP, HTTPS, file and data URLs. It does not enforce browser CORS rules or store cookies automatically. Constructor options customize TLS, synchronous request policy, DOM parsing and text decoding.
 *
 * [MDN Reference](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest)
 */
export class XMLHttpRequest extends RequestEventTarget<
	XMLHttpRequestEventMap,
	globalThis.XMLHttpRequest
> {
	/** The client has been created, but `open()` has not been called. */
	static readonly UNSENT = ReadyState.UNSENT

	/** `open()` has been called; request headers can be set before `send()`. */
	static readonly OPENED = ReadyState.OPENED

	/** Response status and headers are available. */
	static readonly HEADERS_RECEIVED = ReadyState.HEADERS_RECEIVED

	/** The response body is being received. */
	static readonly LOADING = ReadyState.LOADING

	/** The request has completed, successfully or unsuccessfully. */
	static readonly DONE = ReadyState.DONE

	/** Alias for the constructor, preserving the named CommonJS export. */
	static readonly XMLHttpRequest = XMLHttpRequest

	/** The client has been created, but `open()` has not been called. */
	get UNSENT(): 0 {
		return ReadyState.UNSENT
	}

	/** `open()` has been called; request headers can be set before `send()`. */
	get OPENED(): 1 {
		return ReadyState.OPENED
	}

	/** Response status and headers are available. */
	get HEADERS_RECEIVED(): 2 {
		return ReadyState.HEADERS_RECEIVED
	}

	/** The response body is being received. */
	get LOADING(): 3 {
		return ReadyState.LOADING
	}

	/** The request has completed, successfully or unsuccessfully. */
	get DONE(): 4 {
		return ReadyState.DONE
	}

	/**
	 * Handles changes to `readyState`. During synchronous `send()`, only the DONE transition is notified.
	 *
	 * [MDN Reference](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/readystatechange_event)
	 */
	get onreadystatechange(): EventHandler<Event> {
		return this.getHandler('readystatechange')
	}

	set onreadystatechange(handler: EventHandler<Event>) {
		this.setHandler('readystatechange', handler)
	}

	readonly #upload = new RequestEventTarget<
		XMLHttpRequestEventTargetEventMap,
		globalThis.XMLHttpRequestUpload
	>()

	/**
	 * The XMLHttpRequest **`upload`** property returns an event target that can be observed to monitor an upload's progress.
	 *
	 * Upload progress events are available for asynchronous requests whose upload listeners were registered before `send()`. Synchronous requests do not dispatch upload progress events.
	 *
	 * [MDN Reference](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/upload)
	 */
	get upload(): RequestEventTarget<
		XMLHttpRequestEventTargetEventMap,
		globalThis.XMLHttpRequestUpload
	> {
		return this.#upload
	}

	readonly #options: NormalizedOptions
	readonly #response: ResponseData
	#state: ReadyState = ReadyState.UNSENT
	#async = true
	#sending = false
	#method = 'GET'
	#url = ''
	#headers: Record<string, string> = nullPrototypeObject()
	#headerNames: Record<string, string> = nullPrototypeObject()
	#controller: AbortController | undefined
	#timer: ReturnType<typeof setTimeout> | undefined
	#timeout = 0
	#startedAt = 0
	#credentials = false
	#generation = 0
	#uploadComplete = true
	#uploadLoaded = 0
	#uploadListeners = false

	/** Creates an XHR client with optional Node-specific transport, parsing and decoding options. */
	constructor(options: Options = {}) {
		super()

		this.#options = normalizeOptions(options)
		this.#response = new ResponseData(this.#options)
	}

	/**
	 * The **`XMLHttpRequest.readyState`** property returns the state an XMLHttpRequest client is in. An XHR client exists in one of five states.
	 *
	 * States are UNSENT (0), OPENED (1), HEADERS_RECEIVED (2), LOADING (3), and DONE (4).
	 *
	 * [MDN Reference](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/readyState)
	 */
	get readyState(): number {
		return this.#state
	}

	/**
	 * The XMLHttpRequest **`response`** property returns the response's body content as an ArrayBuffer, a Blob, a Document, a JavaScript Object, or a string, depending on the value of the request's responseType property.
	 *
	 * Returns `unknown` for type safety; narrow it according to `responseType`. Document responses require the `xmlParser` constructor option.
	 *
	 * [MDN Reference](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/response)
	 */
	get response(): unknown {
		return this.#response.value(this.#state)
	}

	/**
	 * The read-only XMLHttpRequest property **`responseText`** returns the text received from a server following a request being sent.
	 *
	 * Only available when `responseType` is empty or `"text"`; otherwise throws `InvalidStateError`. The `textDecoder` option customizes decoding.
	 *
	 * [MDN Reference](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/responseText)
	 */
	get responseText(): string {
		return this.#response.text(this.#state)
	}

	/**
	 * The **`XMLHttpRequest.responseXML`** read-only property returns a Document containing the HTML or XML retrieved by the request; or null if the request was unsuccessful, has not yet been sent, or if the data can't be parsed as XML or HTML.
	 *
	 * Node has no built-in DOM parser. Uses the `xmlParser` option and returns `null` when no parser is supplied. HTML parsing requires `responseType = "document"`.
	 *
	 * [MDN Reference](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/responseXML)
	 */
	get responseXML(): Document | null {
		return this.#response.xml(this.#state)
	}

	/**
	 * The read-only **`XMLHttpRequest.responseURL`** property returns the serialized URL of the response or the empty string if the URL is null. If the URL is returned, any URL fragment present in the URL will be stripped away. The value of responseURL will be the final URL obtained after any redirects.
	 *
	 * [MDN Reference](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/responseURL)
	 */
	get responseURL(): string {
		return this.#response.head?.url ?? ''
	}

	/**
	 * The read-only **`XMLHttpRequest.status`** property returns the numerical HTTP status code of the XMLHttpRequest's response.
	 *
	 * Returns 0 before a response is available and after a network error.
	 *
	 * [MDN Reference](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/status)
	 */
	get status(): number {
		return this.#response.head?.status ?? 0
	}

	/**
	 * The read-only **`XMLHttpRequest.statusText`** property returns a string containing the response's status message as returned by the HTTP server. Unlike XMLHttpRequest.status which indicates a numerical status code, this property contains the text of the response status, such as "OK" or "Not Found". If the request's readyState is in UNSENT or OPENED state, the value of statusText will be an empty string.
	 *
	 * Network errors also return an empty string; diagnostic errors are not exposed through this property.
	 *
	 * [MDN Reference](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/statusText)
	 */
	get statusText(): string {
		return this.#response.head?.statusText ?? ''
	}

	/**
	 * The XMLHttpRequest property **`responseType`** is an enumerated string value specifying the type of data contained in the response.
	 *
	 * Node supports binary and JSON responses for synchronous requests. The `"document"` value is a Node extension that requires `xmlParser`. Preserved when `open()` is called again.
	 *
	 * [MDN Reference](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/responseType)
	 */
	get responseType(): XMLHttpRequestResponseType {
		return this.#response.type
	}

	set responseType(type: XMLHttpRequestResponseType) {
		const value = `${type}`
		if (!isResponseType(value)) {
			return
		}
		if (this.#state === ReadyState.LOADING || this.#state === ReadyState.DONE) {
			throw invalidState()
		}

		this.#response.type = value
	}

	/**
	 * The **`XMLHttpRequest.timeout`** property is an unsigned long representing the number of milliseconds a request can take before automatically being terminated. The default value is 0, which means there is no timeout.
	 *
	 * Node allows timeouts for synchronous requests. An asynchronous timeout fires a `timeout` event; a synchronous timeout throws `TimeoutError` without firing failure events. Worker health monitoring is independent of this request timeout.
	 *
	 * [MDN Reference](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/timeout)
	 */
	get timeout(): number {
		return this.#timeout
	}

	set timeout(value: number) {
		this.#timeout = Number(value) >>> 0
		this.#scheduleTimeout()
	}

	/**
	 * The **`XMLHttpRequest.withCredentials`** property stores whether credentials should be included with cross-site requests.
	 *
	 * In this Node implementation, the value has no transport effect: CORS is not enforced and there is no automatic cookie jar. Explicit authentication headers and TLS options are configured separately. Setting this property after sending or after receiving headers throws `InvalidStateError`.
	 *
	 * [MDN Reference](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/withCredentials)
	 */
	get withCredentials(): boolean {
		return this.#credentials
	}

	set withCredentials(value: boolean) {
		if (this.#state > ReadyState.OPENED || this.#sending) {
			throw invalidState()
		}

		this.#credentials = Boolean(value)
	}

	/**
	 * The XMLHttpRequest method **`open()`** initializes a newly-created request, or re-initializes an existing one.
	 *
	 * Relative URLs resolve against the `origin` constructor option. Omitting `async` enables asynchronous requests. Passing `false` selects a synchronous `send()` that blocks the calling event loop; `syncPolicy` controls whether synchronous requests are allowed or warned about.
	 *
	 * [MDN Reference](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/open)
	 */
	open(method: string, url: string | URL): void

	/**
	 * The XMLHttpRequest method **`open()`** initializes a newly-created request, or re-initializes an existing one.
	 *
	 * Relative URLs resolve against the `origin` constructor option. Omitting `async` enables asynchronous requests. Passing `false` selects a synchronous `send()` that blocks the calling event loop; `syncPolicy` controls whether synchronous requests are allowed or warned about.
	 *
	 * [MDN Reference](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/open)
	 */
	open(
		method: string,
		url: string | URL,
		async: boolean,
		username?: string | null,
		password?: string | null,
	): void
	open(
		method: string,
		url: string | URL,
		async?: boolean,
		username?: string | null,
		password?: string | null,
	): void {
		if (arguments.length < 2) {
			throw new TypeError('open requires method and URL')
		}

		const normalizedMethod = normalizeMethod(String(method))
		const parsedURL = parseRequestURL(String(url), this.#options.origin, username, password)

		this.#cancel()
		this.#generation++
		this.#method = normalizedMethod
		this.#url = parsedURL.href
		this.#async = arguments.length < 3 ? true : Boolean(async)
		this.#headers = nullPrototypeObject()
		this.#headerNames = nullPrototypeObject()
		this.#response.reset()
		this.#sending = false

		if (!this.#async && this.#options.syncPolicy === 'warn') {
			warnSyncDeprecatedOnce()
		}
		if (this.#state !== ReadyState.OPENED) {
			this.#changeState(ReadyState.OPENED)
		}
	}

	/**
	 * The XMLHttpRequest method **`setRequestHeader()`** sets the value of an HTTP request header. When using setRequestHeader(), you must call it after calling open(), but before calling send(). If this method is called several times with the same header, the values are merged into one single request header.
	 *
	 * Forbidden request headers are ignored unless `disableHeaderCheck` is enabled; `Content-Length` and `Transfer-Encoding` always are. Returns `undefined` in either case.
	 *
	 * [MDN Reference](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/setRequestHeader)
	 */
	setRequestHeader(name: string, value: string): void {
		if (arguments.length < 2) {
			throw new TypeError('setRequestHeader requires name and value')
		}
		name = toByteString(name)
		value = toByteString(value)
		if (this.#state !== ReadyState.OPENED || this.#sending) {
			throw invalidState()
		}

		value = normalizeHeaderValue(value)
		validateHeader(name, value)
		const key = name.toLowerCase()
		if (
			isFramingHeader(key) ||
			(!this.#options.disableHeaderCheck && forbiddenHeader(key, value))
		) {
			return
		}

		this.#headerNames[key] ??= name
		this.#headers[key] = key in this.#headers ? `${this.#headers[key]}, ${value}` : value
	}

	/**
	 * Returns a stored request header by its case-insensitive name, or `null` when absent.
	 *
	 * @deprecated Non-standard Node extension; track request headers in application code instead.
	 */
	getRequestHeader(name: string): string | null {
		return this.#headers[String(name).toLowerCase()] ?? null
	}

	/**
	 * The XMLHttpRequest method **`getResponseHeader()`** returns the string containing the text of a particular header's value.
	 *
	 * Header names are case-insensitive. Returns `null` when unavailable; `Set-Cookie` and `Set-Cookie2` are hidden.
	 *
	 * [MDN Reference](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/getResponseHeader)
	 */
	getResponseHeader(name: string): string | null {
		if (arguments.length === 0) {
			throw new TypeError('getResponseHeader requires a name')
		}

		return this.#state < ReadyState.HEADERS_RECEIVED
			? null
			: (this.#response.headers[String(name).toLowerCase()] ?? null)
	}

	/**
	 * The XMLHttpRequest method **`getAllResponseHeaders()`** returns all the response headers, separated by CRLF, as a string, or an empty string if no response is available.
	 *
	 * Headers are sorted case-insensitively and every line ends in CRLF. `Set-Cookie` and `Set-Cookie2` are hidden.
	 *
	 * [MDN Reference](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/getAllResponseHeaders)
	 */
	getAllResponseHeaders(): string {
		if (this.#state < ReadyState.HEADERS_RECEIVED) {
			return ''
		}

		return Object.entries(this.#response.headers)
			.sort(compareHeaderNames)
			.map(([name, value]) => `${name}: ${value}\r\n`)
			.join('')
	}

	/**
	 * The XMLHttpRequest method **`overrideMimeType()`** specifies a MIME type other than the one provided by the server to be used instead when interpreting the data being transferred in a request.
	 *
	 * Call before the LOADING or DONE state. Invalid MIME types use `application/octet-stream`.
	 *
	 * [MDN Reference](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/overrideMimeType)
	 */
	overrideMimeType(mime: string): void {
		if (arguments.length === 0) {
			throw new TypeError('overrideMimeType requires a MIME type')
		}
		if (this.#state >= ReadyState.LOADING) {
			throw invalidState()
		}

		this.#response.overrideMime(String(mime))
	}

	/**
	 * The XMLHttpRequest method **`send()`** sends the request to the server.
	 *
	 * GET and HEAD ignore the body. Sending a Document requires `documentSerializer`. Synchronous requests reject custom Agent instances and throw `NetworkError` or `TimeoutError` on failure without dispatching failure events.
	 *
	 * [MDN Reference](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/send)
	 */
	send(body?: Document | XMLHttpRequestBodyInit | null): void {
		const requestBody = convertBody(body)
		this.#assertSendable()
		const data = this.#requestData(requestBody)
		this.#sending = true

		if (this.#async) {
			this.#sendAsync(data)
		} else {
			this.#sendSync(data)
		}
	}

	/**
	 * The **`XMLHttpRequest.abort()`** method aborts the request if it has already been sent. When a request is aborted, its readyState is changed to XMLHttpRequest.UNSENT (0) and the request's status code is set to 0.
	 *
	 * [MDN Reference](https://developer.mozilla.org/docs/Web/API/XMLHttpRequest/abort)
	 */
	abort(): void {
		const inflight = this.#sending && this.#async

		this.#cancel()
		this.#generation++

		if (inflight) {
			this.#fail('abort')
		}
		if (this.#state === ReadyState.DONE) {
			this.#state = ReadyState.UNSENT
			this.#response.reset()
		}
	}

	#assertSendable(): void {
		if (this.#state !== ReadyState.OPENED || this.#sending) {
			throw invalidState()
		}
		if (!this.#async && this.#options.syncPolicy === 'disabled') {
			throw new DOMException('Synchronous requests are disabled by syncPolicy', 'NetworkError')
		}
		if (!this.#async && this.#options.agent && typeof this.#options.agent === 'object') {
			throw new TypeError('Custom agents are not supported for synchronous requests')
		}
	}

	#requestData(body: RequestBody): RequestData {
		return {
			url: this.#url,
			method: this.#method,
			headers: { ...this.#headers },
			headerNames: { ...this.#headerNames },
			body: extractBody(['GET', 'HEAD'].includes(this.#method) ? null : body, this.#options),
			options: this.#options,
		}
	}

	#sendSync(data: RequestData): void {
		try {
			this.#complete(performSync(data, this.#timeout))
		} catch (error) {
			this.#response.reset()
			this.#state = ReadyState.DONE
			this.#sending = false
			throw error
		}
	}

	#sendAsync(data: RequestData): void {
		const generation = this.#generation
		const controller = new AbortController()

		this.#controller = controller
		this.#startedAt = performance.now()
		this.#uploadComplete = data.body.content === null || !isHttpURL(new URL(data.url))
		this.#uploadLoaded = 0
		this.#uploadListeners = hasProgressListeners(this.upload)
		fireProgressEvent(this, 'loadstart')

		if (!this.#isCurrent(generation)) {
			return
		}
		if (!this.#uploadComplete) {
			this.#fireUpload('loadstart', 0, data.body.length)
		}
		if (!this.#isCurrent(generation)) {
			return
		}

		this.#scheduleTimeout()

		void performRequest(data, controller.signal, {
			headers: (head) => this.#onHeaders(generation, head),
			chunk: (bytes) => this.#onChunk(generation, bytes),
			uploadProgress: (loaded, total) => this.#onUploadProgress(generation, loaded, total),
			uploadDone: (total) => this.#onUploadDone(generation, total),
		}).then(
			(result) => {
				if (this.#isCurrent(generation)) {
					this.#complete(result)
				}
			},
			(error: unknown) => this.#onError(generation, data, error),
		)
	}

	#onHeaders(generation: number, head: ResponseHead): void {
		if (!this.#isCurrent(generation)) {
			return
		}

		this.#response.head = head
		this.#changeState(ReadyState.HEADERS_RECEIVED)
	}

	#onChunk(generation: number, bytes: Buffer<ArrayBuffer>): void {
		if (!this.#isCurrent(generation)) {
			return
		}

		this.#response.append(bytes)
		this.#changeState(ReadyState.LOADING)
		if (this.#isCurrent(generation)) {
			fireProgressEvent(this, 'progress', this.#response.size, this.#total())
		}
	}

	#onUploadProgress(generation: number, loaded: number, total: number): void {
		const advanced = loaded > this.#uploadLoaded
		if (this.#isCurrent(generation) && !this.#uploadComplete && advanced) {
			this.#uploadLoaded = loaded
			this.#fireUpload('progress', loaded, total)
		}
	}

	#onUploadDone(generation: number, total: number): void {
		if (!this.#isCurrent(generation) || this.#uploadComplete) {
			return
		}

		this.#fireUpload('progress', total, total)
		if (!this.#isCurrent(generation)) {
			return
		}

		this.#uploadComplete = true
		this.#fireUpload('load', total, total)
		if (this.#isCurrent(generation)) {
			this.#fireUpload('loadend', total, total)
		}
	}

	#onError(generation: number, data: RequestData, error: unknown): void {
		if (this.#isCurrent(generation)) {
			publishError(this, data, error)
		}
		if (this.#isCurrent(generation)) {
			this.#fail('error')
		}
	}

	#complete(result: Result): void {
		const generation = this.#generation

		this.#response.head = result
		this.#response.bytes = Buffer.from(
			result.bytes.buffer,
			result.bytes.byteOffset,
			result.bytes.byteLength,
		)

		this.#uploadComplete = true

		const loaded = result.bytes.byteLength
		const total = this.#total()
		if (this.#async) {
			fireProgressEvent(this, 'progress', loaded, total)
		}
		if (!this.#isCurrent(generation)) {
			return
		}

		this.#sending = false
		this.#cancel()
		this.#changeState(ReadyState.DONE)
		if (generation !== this.#generation || this.#state !== ReadyState.DONE) {
			return
		}

		fireProgressEvent(this, 'load', loaded, total)
		fireProgressEvent(this, 'loadend', loaded, total)
	}

	#fail(type: 'error' | 'abort' | 'timeout'): void {
		this.#cancel()
		this.#sending = false
		this.#response.reset()
		this.#changeState(ReadyState.DONE)
		if (!this.#uploadComplete) {
			this.#uploadComplete = true
			this.#fireUpload(type)
			this.#fireUpload('loadend')
		}

		fireProgressEvent(this, type)
		fireProgressEvent(this, 'loadend')
	}

	#changeState(state: ReadyState): void {
		this.#state = state
		this.dispatchEvent(new Event('readystatechange'))
	}

	/** Whether the request that `generation` identifies is still the one being sent: no `open()` or `abort()` since. */
	#isCurrent(generation: number): boolean {
		return generation === this.#generation && this.#sending
	}

	#fireUpload(type: string, loaded?: number, total?: number): void {
		if (this.#uploadListeners) {
			fireProgressEvent(this.upload, type, loaded, total)
		}
	}

	#total(): number {
		return this.#response.head?.expectedLength ?? 0
	}

	#cancel(): void {
		clearTimeout(this.#timer)
		this.#timer = undefined
		this.#controller?.abort()
		this.#controller = undefined
	}

	#scheduleTimeout(): void {
		clearTimeout(this.#timer)
		if (!this.#sending || !this.#async || this.#timeout === 0) {
			return
		}

		const remaining = Math.max(0, this.#timeout - (performance.now() - this.#startedAt))
		this.#timer = setTimeout(
			() => {
				if (performance.now() - this.#startedAt >= this.#timeout) {
					this.#fail('timeout')
				} else {
					this.#scheduleTimeout()
				}
			},
			Math.min(remaining, maxTimerDelay),
		)
		if (this.#options.autoUnref) {
			this.#timer.unref()
		}
	}
}

let syncDeprecationWarned = false

const warnSyncDeprecatedOnce = (): void => {
	if (syncDeprecationWarned) {
		return
	}

	syncDeprecationWarned = true
	process.emitWarning(
		'Synchronous XMLHttpRequest blocks the event loop and is deprecated. Use asynchronous requests, or set syncPolicy to "enabled" to silence this warning. See https://xhr.spec.whatwg.org/#sync-flag',
		{ type: 'DeprecationWarning', code: 'XHR_SYNC' },
	)
}

const responseTypes: readonly string[] = [
	'',
	'arraybuffer',
	'blob',
	'document',
	'json',
	'text',
] satisfies XMLHttpRequestResponseType[]

const isResponseType = (value: string): value is XMLHttpRequestResponseType => {
	return responseTypes.includes(value)
}

const progressEventTypes = ['loadstart', 'progress', 'abort', 'error', 'timeout', 'load', 'loadend']

const hasProgressListeners = (target: EventTarget): boolean =>
	progressEventTypes.some((type) => getEventListeners(target, type).length > 0)

const normalizeMethod = (method: string): string => {
	if (!/^[!#$%&'*+.^_`|~\w-]+$/.test(method)) {
		throw new DOMException('Invalid HTTP method', 'SyntaxError')
	}
	if (isForbiddenMethod(method)) {
		throw new DOMException('Forbidden HTTP method', 'SecurityError')
	}

	return /^(DELETE|GET|HEAD|OPTIONS|POST|PUT)$/i.test(method) ? method.toUpperCase() : method
}

const parseRequestURL = (
	url: string,
	base: string | undefined,
	username: string | null | undefined,
	password: string | null | undefined,
): URL => {
	const parsed = URL.parse(url, base)
	if (parsed === null) {
		throw new DOMException('Invalid URL', 'SyntaxError')
	}
	if (username != null) {
		parsed.username = username
	}
	if (password != null) {
		parsed.password = password
	}

	return parsed
}

/** Byte-case-insensitive order, as `getAllResponseHeaders()` requires. */
const compareHeaderNames = ([a]: [string, string], [b]: [string, string]): number => {
	const left = a.toUpperCase()
	const right = b.toUpperCase()

	return Number(left > right) - Number(left < right)
}

for (const name of ['UNSENT', 'OPENED', 'HEADERS_RECEIVED', 'LOADING', 'DONE'] as const) {
	Object.defineProperty(XMLHttpRequest, name, { writable: false, configurable: false })
}
