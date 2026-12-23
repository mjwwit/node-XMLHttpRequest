import type { Worker } from 'node:worker_threads'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { XMLHttpRequest } from '#lib/xhr.js'
import { send, startServer } from './test-support/xhr.mjs'

let server: Worker
let url: string

beforeAll(async () => {
	;({ server, url } = await startServer())
})

afterAll(async () => {
	await server.terminate()
})

/** GitHub's Intel Macs are several times slower than its other runners. */
const runsOnSlowMac = process.platform === 'darwin' && process.env['CI'] !== undefined

const downloadLimit = runsOnSlowMac ? 25_000 : 5000

it('uploads and downloads 400 MB within the download limit', async () => {
	const bytes = Buffer.alloc(400_000_000, 0xa5)
	const xhr = new XMLHttpRequest()
	xhr.open('POST', url + '/storage/performance')

	await send(xhr, false, bytes)

	expect(xhr.responseText).toBe(String(bytes.length))

	xhr.open('GET', url + '/storage/performance')
	xhr.responseType = 'arraybuffer'
	const started = performance.now()

	await send(xhr, false)

	const elapsed = performance.now() - started
	const result = xhr.response as ArrayBuffer
	expect(elapsed).toBeLessThan(downloadLimit)
	expect(result.byteLength).toBe(bytes.length)
	expect(Buffer.from(result).equals(bytes)).toBe(true)
}, 60000)
