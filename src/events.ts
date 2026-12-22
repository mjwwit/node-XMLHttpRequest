/**
 * API documentation adapted from TypeScript 7.0.2's lib.dom.d.ts.
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Documentation licensed under Apache-2.0; see licenses/TypeScript.txt.
 * Modified to describe this implementation's Node-specific APIs and behavior.
 */
export class ProgressEvent<T extends EventTarget = EventTarget>
	extends Event
	implements globalThis.ProgressEvent<T>
{
	readonly lengthComputable: boolean
	readonly loaded: number
	readonly total: number
	declare readonly target: T | null

	constructor(type: string, init?: ProgressEventInit | null) {
		super(type, init ?? undefined)

		this.lengthComputable = Boolean(init?.lengthComputable)
		this.loaded = finiteNumber(init?.loaded ?? 0, 'loaded')
		this.total = finiteNumber(init?.total ?? 0, 'total')
	}
}

export const fireProgressEvent = (
	target: EventTarget,
	type: string,
	loaded = 0,
	total = 0,
): void => {
	target.dispatchEvent(new ProgressEvent(type, { loaded, total, lengthComputable: total > 0 }))
}

interface TypedEventTarget<EventMap, This> extends EventTarget {
	addEventListener<Type extends keyof EventMap>(
		type: Type,
		listener: ((this: This, event: EventMap[Type]) => unknown) | null,
		options?: boolean | AddEventListenerOptions,
	): void
	addEventListener(
		type: string,
		listener: EventListenerOrEventListenerObject | null,
		options?: boolean | AddEventListenerOptions,
	): void
	removeEventListener<Type extends keyof EventMap>(
		type: Type,
		listener: ((this: This, event: EventMap[Type]) => unknown) | null,
		options?: boolean | EventListenerOptions,
	): void
	removeEventListener(
		type: string,
		listener: EventListenerOrEventListenerObject | null,
		options?: boolean | EventListenerOptions,
	): void
}

/** `EventTarget` with listener overloads typed by an event map, like TypeScript's DOM event targets. */
const TypedEventTarget = EventTarget as new <EventMap, This>() => TypedEventTarget<EventMap, This>

/**
 * **`XMLHttpRequestEventTarget`** describes the event handlers shared by an XHR client and its upload target.
 *
 * `This` is the listener's `this` type: the XHR client or its upload target. Handler properties use `XMLHttpRequest`, as in TypeScript's DOM types.
 *
 * [MDN Reference](https://developer.mozilla.org/docs/Web/API/XMLHttpRequestEventTarget)
 */
export class RequestEventTarget<
	EventMap extends XMLHttpRequestEventTargetEventMap = XMLHttpRequestEventTargetEventMap,
	This = globalThis.XMLHttpRequestEventTarget,
> extends TypedEventTarget<EventMap, This> {
	#handlers = new Map<string, EventHandler<Event>>()
	#listeners = new Map<string, EventListener>()

	/**
	 * Handles cancellation of an asynchronous request or upload.
	 *
	 * [MDN Reference](https://developer.mozilla.org/docs/Web/API/XMLHttpRequestEventTarget/abort_event)
	 */
	get onabort(): ProgressEventHandler {
		return this.getHandler('abort')
	}

	set onabort(handler: ProgressEventHandler) {
		this.setHandler('abort', handler)
	}

	/**
	 * Handles failure of an asynchronous request or upload. Synchronous failures throw instead.
	 *
	 * [MDN Reference](https://developer.mozilla.org/docs/Web/API/XMLHttpRequestEventTarget/error_event)
	 */
	get onerror(): ProgressEventHandler {
		return this.getHandler('error')
	}

	set onerror(handler: ProgressEventHandler) {
		this.setHandler('error', handler)
	}

	/**
	 * Handles successful completion of a request or upload.
	 *
	 * [MDN Reference](https://developer.mozilla.org/docs/Web/API/XMLHttpRequestEventTarget/load_event)
	 */
	get onload(): ProgressEventHandler {
		return this.getHandler('load')
	}

	set onload(handler: ProgressEventHandler) {
		this.setHandler('load', handler)
	}

	/**
	 * Handles completion after success, failure or cancellation. Synchronous failures do not fire this event.
	 *
	 * [MDN Reference](https://developer.mozilla.org/docs/Web/API/XMLHttpRequestEventTarget/loadend_event)
	 */
	get onloadend(): ProgressEventHandler {
		return this.getHandler('loadend')
	}

	set onloadend(handler: ProgressEventHandler) {
		this.setHandler('loadend', handler)
	}

	/**
	 * Handles the start of an asynchronous request or upload.
	 *
	 * [MDN Reference](https://developer.mozilla.org/docs/Web/API/XMLHttpRequestEventTarget/loadstart_event)
	 */
	get onloadstart(): ProgressEventHandler {
		return this.getHandler('loadstart')
	}

	set onloadstart(handler: ProgressEventHandler) {
		this.setHandler('loadstart', handler)
	}

	/**
	 * Handles download or upload progress for asynchronous requests.
	 *
	 * [MDN Reference](https://developer.mozilla.org/docs/Web/API/XMLHttpRequestEventTarget/progress_event)
	 */
	get onprogress(): ProgressEventHandler {
		return this.getHandler('progress')
	}

	set onprogress(handler: ProgressEventHandler) {
		this.setHandler('progress', handler)
	}

	/**
	 * Handles an asynchronous request or upload timeout. Synchronous timeouts throw `TimeoutError` instead.
	 *
	 * [MDN Reference](https://developer.mozilla.org/docs/Web/API/XMLHttpRequestEventTarget/timeout_event)
	 */
	get ontimeout(): ProgressEventHandler {
		return this.getHandler('timeout')
	}

	set ontimeout(handler: ProgressEventHandler) {
		this.setHandler('timeout', handler)
	}

	/** Handler properties keep whatever was assigned; event dispatch calls it only if it is a function. */
	protected getHandler<Type extends keyof HandlerEvents>(
		type: Type,
	): EventHandler<HandlerEvents[Type]> {
		return this.#handlers.get(type) ?? null
	}

	protected setHandler<Type extends keyof HandlerEvents>(
		type: Type,
		handler: EventHandler<HandlerEvents[Type]>,
	): void {
		if (!isObject(handler)) {
			this.#removeHandler(type)
			return
		}

		this.#handlers.set(type, handler as EventHandler<Event>)
		if (this.#listeners.has(type)) {
			return
		}

		const listener: EventListener = (event) => {
			const current = this.#handlers.get(type)

			if (typeof current === 'function') {
				Reflect.apply(current, this, [event])
			}
		}

		this.#listeners.set(type, listener)
		this.addEventListener(type, listener)
	}

	#removeHandler(type: string): void {
		const listener = this.#listeners.get(type)

		if (listener) {
			this.removeEventListener(type, listener)
		}

		this.#listeners.delete(type)
		this.#handlers.delete(type)
	}
}

export type EventHandler<E extends Event> =
	| ((this: globalThis.XMLHttpRequest, event: E) => unknown)
	| null

type ProgressEventHandler = EventHandler<globalThis.ProgressEvent>

/** Event types of the handler properties, as TypeScript's DOM declarations type them. */
interface HandlerEvents {
	abort: globalThis.ProgressEvent
	error: globalThis.ProgressEvent
	load: globalThis.ProgressEvent
	loadend: globalThis.ProgressEvent
	loadstart: globalThis.ProgressEvent
	progress: globalThis.ProgressEvent
	timeout: globalThis.ProgressEvent
	readystatechange: Event
}

const finiteNumber = (value: unknown, member: string): number => {
	const number = Number(value)
	if (!Number.isFinite(number)) {
		throw new TypeError(`ProgressEventInit.${member} must be a finite number`)
	}

	return number
}

const isObject = (value: unknown): value is object =>
	(typeof value === 'object' && value !== null) || typeof value === 'function'
