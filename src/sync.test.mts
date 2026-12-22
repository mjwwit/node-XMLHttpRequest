import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { noBody } from '../dist/body.js'
import type { performSync as PerformSync } from './sync.js'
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
			run({ url: 'data:,x', method: 'GET', headers: {}, body: noBody, options: {} }, 0),
		).toThrow(expect.objectContaining({ name: 'NetworkError' }))
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
})

it('fails fast when the worker script is missing', () => {
	const { directory, run } = isolatedTransport()

	try {
		rmSync(join(directory, 'sync-worker.js'))

		expect(() =>
			run({ url: 'data:,x', method: 'GET', headers: {}, body: noBody, options: {} }, 0),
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

it('detects a worker that exits before starting, even with unlimited request timeout', () => {
	const { directory, run } = isolatedTransport()

	try {
		writeFileSync(join(directory, 'sync-worker.js'), 'process.exit(2);\n')

		expect(() =>
			run({ url: 'data:,x', method: 'GET', headers: {}, body: noBody, options: {} }, 0),
		).toThrow(
			expect.objectContaining({
				name: 'NetworkError',
				message: 'Synchronous transport worker did not start',
			}),
		)
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
}, 15000)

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
