import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it, vi } from 'vitest'
import { noBody } from '#lib/body.js'
import { normalizeOptions } from '#lib/options.js'
import type { performSync as PerformSync } from '#lib/sync.js'
import { XMLHttpRequest } from '#lib/xhr.js'
import { startServer } from './test-support/xhr.mjs'

const isolatedTransport = (): { directory: string; run: typeof PerformSync } => {
	const directory = mkdtempSync(join(tmpdir(), 'xhr-worker-test-'))
	cpSync(new URL('../dist/', import.meta.url), directory, { recursive: true })

	const require = createRequire(import.meta.url)
	const module = require(join(directory, 'sync.js')) as { performSync: typeof PerformSync }
	return { directory, run: module.performSync }
}

it('reports transport module startup failures through shared reply', () => {
	const { directory, run } = isolatedTransport()

	try {
		rmSync(join(directory, 'transport.js'))

		expect(() =>
			run(
				{
					url: 'data:,x',
					method: 'GET',
					headers: {},
					headerNames: {},
					body: noBody,
					options: normalizeOptions({}),
				},
				0,
			),
		).toThrow(expect.objectContaining({ name: 'NetworkError' }))
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
})

it('reports a worker that exits after starting without waiting for the stall limit', () => {
	const { directory, run } = isolatedTransport()

	try {
		writeFileSync(join(directory, 'transport.js'), 'process.exit(3)\n')
		const startedAt = performance.now()

		expect(() =>
			run(
				{
					url: 'data:,x',
					method: 'GET',
					headers: {},
					headerNames: {},
					body: noBody,
					options: normalizeOptions({}),
				},
				0,
			),
		).toThrow(
			expect.objectContaining({
				name: 'NetworkError',
				message: 'Synchronous transport worker returned no result',
			}),
		)
		expect(performance.now() - startedAt).toBeLessThan(2000)
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
})

it('fails fast when the worker script is missing', () => {
	const { directory, run } = isolatedTransport()

	try {
		rmSync(join(directory, 'sync-worker.js'))

		expect(() =>
			run(
				{
					url: 'data:,x',
					method: 'GET',
					headers: {},
					headerNames: {},
					body: noBody,
					options: normalizeOptions({}),
				},
				0,
			),
		).toThrow(
			expect.objectContaining({
				name: 'NetworkError',
				message: expect.stringContaining('Synchronous transport worker not found'),
			}),
		)
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
})

it.each([
	['exits before starting', 'process.exit(2)', 'Synchronous transport worker did not start'],
	[
		'stops sending heartbeats',
		"Atomics.add(require('node:worker_threads').workerData.control, 1, 1); for (;;) {}",
		'Synchronous transport worker stopped responding',
	],
])('detects a worker that %s, even with unlimited request timeout', (_, script, message) => {
	const { directory, run } = isolatedTransport()

	try {
		writeFileSync(join(directory, 'sync-worker.js'), `${script}\n`)

		expect(() =>
			run(
				{
					url: 'data:,x',
					method: 'GET',
					headers: {},
					headerNames: {},
					body: noBody,
					options: normalizeOptions({}),
				},
				0,
				100,
			),
		).toThrow(expect.objectContaining({ name: 'NetworkError', message }))
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
})

it('survives a pause of the whole process when the caller resumes before the worker', () => {
	const now = performance.now.bind(performance)
	const clock = vi.spyOn(performance, 'now')
	const wait = vi.spyOn(Atomics, 'wait').mockImplementationOnce(() => {
		clock.mockImplementation(() => now() + 60_000)
		return 'timed-out'
	})
	const xhr = new XMLHttpRequest({ syncPolicy: 'enabled' })
	xhr.open('GET', 'data:,resumed', false)

	try {
		xhr.send()
	} finally {
		wait.mockRestore()
		clock.mockRestore()
	}

	expect(xhr.responseText).toBe('resumed')
})

it('exposes the underlying error and its code as the cause', () => {
	const xhr = new XMLHttpRequest({ syncPolicy: 'enabled' })
	xhr.open('GET', 'http://127.0.0.1:1/', false)

	expect(() => xhr.send()).toThrow(
		expect.objectContaining({
			name: 'NetworkError',
			cause: expect.objectContaining({ code: 'ECONNREFUSED' }),
		}),
	)
})

it('honors --use-env-proxy for async requests and in the sync transport worker', async () => {
	const { server, url } = await startServer()
	const script = fileURLToPath(new URL('./test-support/proxied-requests.mts', import.meta.url))

	try {
		const output = execFileSync(
			process.execPath,
			['--use-env-proxy', script, 'http://proxied.invalid/text'],
			{
				encoding: 'utf8',
				env: { ...process.env, HTTP_PROXY: url, http_proxy: url, NO_PROXY: '', no_proxy: '' },
			},
		)

		expect(JSON.parse(output)).toEqual(['Hello world!', 'Hello world!'])
	} finally {
		await server.terminate()
	}
})
