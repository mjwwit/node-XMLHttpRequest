import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import XHR, { XMLHttpRequest } from 'xmlhttprequest-ssl'

const require = createRequire(import.meta.url)

assert.equal(XHR, XMLHttpRequest)
assert.equal(require('xmlhttprequest-ssl'), XHR)
assert.equal(require('xmlhttprequest-ssl').XMLHttpRequest, XHR)
assert.equal(require('./node_modules/xmlhttprequest-ssl'), XHR)

const pkg = require('xmlhttprequest-ssl/package.json')

assert.deepEqual(pkg.dependencies, {})

const dist = new URL('./node_modules/xmlhttprequest-ssl/dist/', import.meta.url)

for (const file of readdirSync(dist)) {
	assert.doesNotMatch(file, /\.map$/)
	assert.doesNotMatch(readFileSync(new URL(file, dist), 'utf8'), /sourceMappingURL/)
}

for (const internal of [
	'xmlhttprequest-ssl/dist/xhr.js',
	'xmlhttprequest-ssl/lib/XMLHttpRequest',
]) {
	assert.throws(() => require(internal), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' })
	await assert.rejects(import(internal), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' })
}

for (const sync of [false, true]) {
	const xhr = new XHR({ syncPolicy: 'enabled' })
	xhr.open('GET', 'data:,packed', !sync)

	const done = sync
		? undefined
		: new Promise<void>((resolve) => {
				xhr.onloadend = () => resolve()
			})

	xhr.send()
	await done

	assert.equal(xhr.responseText, 'packed')
}
