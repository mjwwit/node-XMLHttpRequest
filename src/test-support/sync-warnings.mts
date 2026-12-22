import type { Options } from '../../dist/options.js'
import { XMLHttpRequest } from '../../dist/xhr.js'

const syncPolicy = process.argv[2] as Options['syncPolicy'] | ''
const warnings: { name: string; code: string | undefined }[] = []
process.on('warning', (warning: Error & { code?: string }) => {
	warnings.push({ name: warning.name, code: warning.code })
})

for (let index = 0; index < 3; index++) {
	const xhr = new XMLHttpRequest(syncPolicy ? { syncPolicy } : {})
	xhr.open('GET', 'data:,x', false)
	xhr.send()
}

setImmediate(() => process.stdout.write(JSON.stringify(warnings)))
