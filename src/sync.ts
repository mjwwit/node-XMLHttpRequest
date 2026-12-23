import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { MessageChannel, receiveMessageOnPort, Worker, type MessagePort } from 'node:worker_threads'
import {
	ControlSlot,
	createControl,
	type SyncFailure,
	type SyncReply,
	type WorkerInput,
} from './sync-protocol.js'
import { transportOptions, type RequestData, type Result } from './transport.js'

export const performSync = (
	data: RequestData,
	timeout: number,
	pollInterval = defaultPollInterval,
): Result => {
	const control = createControl()
	const channel = new MessageChannel()
	let worker: Worker | undefined

	try {
		worker = startWorker(
			{ ...data, options: transportOptions(data.options) },
			timeout,
			control,
			channel.port2,
		)
		return awaitReply(control, channel.port1, timeout, pollInterval)
	} finally {
		channel.port1.close()
		channel.port2.close()
		void worker?.terminate()
	}
}

const workerScript = join(__dirname, 'sync-worker.js')
const defaultPollInterval = 1000

/** Consecutive polls without a heartbeat before the worker counts as failed. Unlike elapsed time, this stays correct when the whole process was paused. */
const maxMissedPolls = 5

const startWorker = (
	data: RequestData,
	timeout: number,
	control: Int32Array<SharedArrayBuffer>,
	port: MessagePort,
): Worker => {
	if (!existsSync(workerScript)) {
		throw new DOMException(
			`Synchronous transport worker not found: ${workerScript}`,
			'NetworkError',
		)
	}

	try {
		const workerData: WorkerInput = { data, timeout, control, port }
		const worker = new Worker(workerScript, { workerData, transferList: [port] })
		worker.on('error', ignoreWorkerError)

		return worker
	} catch (error) {
		throw exceptionWithCause(
			`Synchronous transport worker failed to start: ${error instanceof Error ? error.message : String(error)}`,
			'NetworkError',
			error,
		)
	}
}

const awaitReply = (
	control: Int32Array<SharedArrayBuffer>,
	port: MessagePort,
	timeout: number,
	pollInterval: number,
): Result => {
	const deadline = timeout === 0 ? Infinity : performance.now() + timeout
	let heartbeat = 0
	let missedPolls = 0

	while (Atomics.load(control, ControlSlot.DONE) === 0) {
		if (performance.now() >= deadline) {
			throw new DOMException('Request timed out', 'TimeoutError')
		}
		if (missedPolls === maxMissedPolls) {
			throw new DOMException(
				`Synchronous transport worker ${heartbeat === 0 ? 'did not start' : 'stopped responding'}`,
				'NetworkError',
			)
		}

		const remaining = Math.max(0, deadline - performance.now())
		Atomics.wait(control, ControlSlot.DONE, 0, Math.min(pollInterval, remaining))

		const current = Atomics.load(control, ControlSlot.HEARTBEAT)
		missedPolls = current === heartbeat ? missedPolls + 1 : 0
		heartbeat = current
	}

	const packet: { message: SyncReply } | undefined = receiveMessageOnPort(port)

	if (!packet) {
		throw new DOMException('Synchronous transport worker returned no result', 'NetworkError')
	}

	if (!packet.message.ok) {
		throw failureException(packet.message)
	}

	return packet.message.result
}

const failureException = ({ name, message, cause, code }: SyncFailure): DOMException => {
	if (cause instanceof Error && code !== undefined) {
		Object.assign(cause, { code })
	}

	return exceptionWithCause(message, name, cause)
}

/** TypeScript's DOM types lack the options argument that Node's `DOMException` accepts. */
const exceptionWithCause = (message: string, name: string, cause: unknown): DOMException => {
	return new DOMException(message, { name, cause } as unknown as string)
}

/** Worker failures surface as a missing heartbeat or reply, which `awaitReply` reports. */
const ignoreWorkerError = (): void => {}
