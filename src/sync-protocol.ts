import type { MessagePort } from 'node:worker_threads'
import type { RequestData, Result } from './transport.js'

export type SyncReply = { ok: true; result: Result } | SyncFailure

export interface SyncFailure {
	ok: false
	name: string
	message: string
	cause: unknown
	/** The cause's `code`, which posting the error to another thread drops. */
	code: unknown
}

export interface WorkerInput {
	data: RequestData
	timeout: number
	control: Int32Array<SharedArrayBuffer>
	port: MessagePort
}

/** Shared slots the worker updates so the blocked caller can wake up and check on it. */
export const ControlSlot = {
	/** Set to 1 once the reply has been posted. */
	DONE: 0,
	/** Incremented on every heartbeat. */
	HEARTBEAT: 1,
} as const

export const createControl = (): Int32Array<SharedArrayBuffer> => {
	const slots = Object.keys(ControlSlot).length
	return new Int32Array(new SharedArrayBuffer(slots * Int32Array.BYTES_PER_ELEMENT))
}

export const heartbeatInterval = 250
