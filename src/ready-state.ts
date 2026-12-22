export const ReadyState = {
	UNSENT: 0,
	OPENED: 1,
	HEADERS_RECEIVED: 2,
	LOADING: 3,
	DONE: 4,
} as const

export type ReadyState = (typeof ReadyState)[keyof typeof ReadyState]

export const invalidState = (message = 'Invalid XMLHttpRequest state'): DOMException => {
	return new DOMException(message, 'InvalidStateError')
}
