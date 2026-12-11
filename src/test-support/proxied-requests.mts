import { XMLHttpRequest } from '../../dist/xhr.js'

const target = process.argv[2] ?? ''
const responses: string[] = []

const asyncRequest = new XMLHttpRequest()
asyncRequest.open('GET', target)
asyncRequest.addEventListener('loadend', () => {
	responses.push(asyncRequest.responseText)

	const syncRequest = new XMLHttpRequest({ syncPolicy: 'enabled' })
	syncRequest.open('GET', target, false)
	syncRequest.send()
	responses.push(syncRequest.responseText)

	process.stdout.write(JSON.stringify(responses))
})
asyncRequest.send()
