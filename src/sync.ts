import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { MessageChannel, receiveMessageOnPort, Worker, type MessagePort } from 'node:worker_threads'
import { transportOptions, type RequestData, type Result } from './transport.js'

export type SyncReply = { ok: true; result: Result } | { ok: false; name: string; message: string }

export interface WorkerLimits {
	/** Milliseconds the worker may take to send its first heartbeat. */
	startup: number
	/** Milliseconds the worker may go without a heartbeat once started. */
	stall: number
}

export const performSync = (
	data: RequestData,
	timeout: number,
	limits: WorkerLimits = defaultWorkerLimits,
): Result => {
	const control = new Int32Array(new SharedArrayBuffer(8))
	const channel = new MessageChannel()
	let worker: Worker | undefined

	try {
		worker = startWorker(
			{ ...data, options: transportOptions(data.options) },
			timeout,
			control,
			channel.port2,
		)
		return awaitReply(control, channel.port1, timeout, limits)
	} finally {
		channel.port1.close()
		channel.port2.close()
		void worker?.terminate()
	}
}

const workerScript = join(__dirname, 'sync-worker.js')
const defaultWorkerLimits: WorkerLimits = { startup: 5000, stall: 30000 }
const pollInterval = 1000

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
		const worker = new Worker(workerScript, {
			workerData: { data, timeout, control, port },
			transferList: [port],
		})
		worker.on('error', () => {})

		return worker
	} catch (error) {
		throw new DOMException(
			`Synchronous transport worker failed to start: ${error instanceof Error ? error.message : String(error)}`,
			'NetworkError',
		)
	}
}

const awaitReply = (
	control: Int32Array<SharedArrayBuffer>,
	port: MessagePort,
	timeout: number,
	limits: WorkerLimits,
): Result => {
	const startedAt = performance.now()
	const poll = Math.min(pollInterval, limits.startup, limits.stall)
	const deadline = timeout === 0 ? Infinity : startedAt + timeout
	let heartbeat = 0
	let aliveAt = startedAt

	while (Atomics.load(control, 0) === 0) {
		if (performance.now() >= deadline) {
			throw new DOMException('Request timed out', 'TimeoutError')
		}

		Atomics.wait(control, 0, 0, Math.min(poll, Math.max(0, deadline - performance.now())))
		const current = Atomics.load(control, 1)

		if (current !== heartbeat) {
			heartbeat = current
			aliveAt = performance.now()
		}

		if (heartbeat === 0 && performance.now() - startedAt > limits.startup) {
			throw new DOMException('Synchronous transport worker did not start', 'NetworkError')
		}

		if (performance.now() - aliveAt > limits.stall) {
			throw new DOMException('Synchronous transport worker stopped responding', 'NetworkError')
		}
	}

	const packet = receiveMessageOnPort(port) as { message: SyncReply } | undefined

	if (!packet) {
		throw new DOMException('Synchronous transport worker returned no result', 'NetworkError')
	}

	if (!packet.message.ok) {
		throw new DOMException(packet.message.message, packet.message.name)
	}

	return packet.message.result
}
