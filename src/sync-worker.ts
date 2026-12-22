import { isMarkedAsUntransferable, workerData } from 'node:worker_threads'
import {
	ControlSlot,
	heartbeatInterval,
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
	port.postMessage(reply, transferList(reply))

	Atomics.store(control, ControlSlot.DONE, 1)
	Atomics.notify(control, ControlSlot.DONE)

	port.close()
}

const transferList = (reply: SyncReply): ArrayBuffer[] => {
	const buffer = reply.ok ? reply.result.bytes.buffer : undefined
	return buffer && !isMarkedAsUntransferable(buffer) ? [buffer] : []
}

process.on('uncaughtException', (error) =>
	finish({ ok: false, name: 'NetworkError', message: error.message }),
)
process.on('unhandledRejection', (error: unknown) =>
	finish({ ok: false, name: 'NetworkError', message: String(error) }),
)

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
		finish({
			ok: false,
			name: controller.signal.aborted ? 'TimeoutError' : 'NetworkError',
			message: error instanceof Error ? error.message : String(error),
		})
	} finally {
		clearTimeout(timer)
	}
})()
