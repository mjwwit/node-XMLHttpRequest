import { isMarkedAsUntransferable, workerData } from 'node:worker_threads'
import {
	ControlSlot,
	heartbeatInterval,
	type SyncFailure,
	type SyncReply,
	type WorkerInput,
} from './sync-protocol.js'
import { maxTimerDelay } from './timers.js'

const { data, timeout, control, port } = workerData as WorkerInput

const beat = (): void => {
	Atomics.add(control, ControlSlot.HEARTBEAT, 1)
}

beat()
const heartbeat = setInterval(beat, heartbeatInterval)
let sent = false

const finish = (reply: SyncReply): void => {
	if (sent) {
		return
	}
	sent = true
	clearInterval(heartbeat)
	try {
		port.postMessage(reply, transferList(reply))
	} catch (error) {
		port.postMessage(failure(error))
	}

	markDone()
	port.close()
}

const failure = (error: unknown): SyncFailure => {
	return {
		ok: false,
		name: 'NetworkError',
		message: error instanceof Error ? error.message : String(error),
		cause: error,
		code: error instanceof Error && 'code' in error ? error.code : undefined,
	}
}

/** Wakes the blocked caller; without a posted reply it reports the worker as failed. */
const markDone = (): void => {
	Atomics.store(control, ControlSlot.DONE, 1)
	Atomics.notify(control, ControlSlot.DONE)
}

const transferList = (reply: SyncReply): ArrayBuffer[] => {
	const buffer = reply.ok ? reply.result.bytes.buffer : undefined
	return buffer && !isMarkedAsUntransferable(buffer) ? [buffer] : []
}

process.on('uncaughtException', (error) => finish(failure(error)))
process.on('unhandledRejection', (error: unknown) => finish(failure(error)))
process.on('exit', markDone)

void (async () => {
	const controller = new AbortController()
	const timer =
		timeout > 0 && timeout <= maxTimerDelay
			? setTimeout(
					() => controller.abort(new DOMException('Request timed out', 'TimeoutError')),
					timeout,
				)
			: undefined

	try {
		const { performRequest } = await import('./transport.js')
		finish({ ok: true, result: await performRequest(data, controller.signal) })
	} catch (error) {
		finish({ ...failure(error), name: controller.signal.aborted ? 'TimeoutError' : 'NetworkError' })
	} finally {
		clearTimeout(timer)
	}
})()
