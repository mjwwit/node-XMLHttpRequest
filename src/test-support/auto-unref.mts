import { XMLHttpRequest } from '#lib/xhr.js'

const [url] = process.argv.slice(2)
const xhr = new XMLHttpRequest({ autoUnref: true })
xhr.timeout = 60_000
xhr.open('GET', `${url}/hang`)
xhr.send()
