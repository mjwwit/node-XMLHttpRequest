import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createServer as createSecureServer } from 'node:https'
import { createServer as createRawServer, type AddressInfo } from 'node:net'
import { Readable } from 'node:stream'
import { TLSSocket } from 'node:tls'
import { parentPort } from 'node:worker_threads'
import {
	brotliCompressSync,
	deflateRawSync,
	deflateSync,
	gzipSync,
	zstdCompressSync,
} from 'node:zlib'

const storage = new Map<string, { chunks: Buffer[]; length: number }>()
const sockets = new WeakMap<IncomingMessage['socket'], number>()
let socketCount = 0
let otherURL: string

const handler = (req: IncomingMessage, res: ServerResponse): void => {
	const url = new URL(req.url ?? '/', 'http://localhost')

	switch (url.pathname) {
		case '/early-response':
			req.pause()
			res.writeHead(413, { 'content-length': '0' })
			res.end()
			return
		case '/upgrade':
			res.writeHead(101, { connection: 'Upgrade', upgrade: 'websocket' })
			res.flushHeaders()
			return
		case '/hang':
			return
		case '/status':
			statusResponse(res, url)
			return
		case '/slow':
			setTimeout(() => res.end('late'), 200)
			return
		case '/trickle':
			res.writeHead(200, { 'content-type': 'text/plain;charset=utf-8', 'content-length': '6' })
			res.write(Buffer.from([0x61, 0xe2]))
			setTimeout(() => res.write(Buffer.from([0x82, 0xac])), 60)
			setTimeout(() => res.end('bc'), 120)
			return
		case '/chunks':
			writeChunks(
				res,
				(url.searchParams.get('hex') ?? '').split(',').map((chunk) => Buffer.from(chunk, 'hex')),
			)
			return
		case '/redirect':
			redirect(
				res,
				Number(url.searchParams.get('status') ?? 302),
				url.searchParams.get('to') ?? '/echo',
			)
			return
		case '/cross':
			redirect(res, 302, otherURL + '/echo')
			return
		case '/loop':
			redirect(res, 302, '/loop')
			return
		case '/unsafe':
			redirect(res, 302, 'file:///etc/passwd')
			return
		case '/chain': {
			const remaining = Number(url.searchParams.get('remaining') ?? 0)
			redirect(res, 302, remaining > 1 ? `/chain?remaining=${remaining - 1}` : '/text')
			return
		}
		case '/broken':
			res.writeHead(200, { 'content-length': '1000' })
			res.write('short')
			setTimeout(() => res.destroy(), 20)
			return
		case '/gzip':
			res.writeHead(200, { 'content-encoding': 'gzip', 'content-type': 'text/plain' })
			res.end(gzipSync('compressed ✓'))
			return
		case '/gzip-bomb':
			res.writeHead(200, { 'content-encoding': 'gzip', 'content-type': 'text/plain' })
			res.end(gzipSync(Buffer.alloc(10_000_000)))
			return
		case '/encoded':
			encodedResponse(res, url)
			return
		case '/headers':
			res.writeHead(200, {
				'x-b': 'b',
				'x-a': 'a',
				'set-cookie': 'session=secret',
				'set-cookie2': 'other=secret',
			})
			res.end('headers')
			return
		case '/duplicate-location':
			res.writeHead(302, ['Location', '/echo', 'Location', '/text'])
			res.end()
			return
		case '/duplicate-headers':
			res.writeHead(200, ['ETag', '"a"', 'ETag', '"b"', 'X-Duplicate', 'a', 'x-duplicate', 'b'])
			res.end()
			return
		case '/fixed-headers':
			res.writeHead(200, {
				'Content-Type': 'text/plain',
				'Content-Length': '11',
				'Set-Cookie': 'foo=bar',
				'Set-Cookie2': 'bar=baz',
				Date: 'Thu, 30 Aug 2012 18:17:53 GMT',
				Connection: 'close',
			})
			res.end('Hello World')
			return
		case '/xml':
			res.writeHead(200, { 'content-type': 'application/xml' })
			res.end('<root/>')
			return
		case '/empty':
			res.writeHead(204)
			res.end()
			return
		case '/text':
			res.writeHead(200, { 'content-type': 'text/plain' })
			res.end('Hello world!')
			return
		case '/binary':
			res.writeHead(200, { 'content-type': 'application/octet-stream' })
			res.end(Buffer.from([1, 5, 6, 7]))
			return
		case '/latin1':
		case '/latin1-invalid':
			res.writeHead(200, {
				'content-type': `text/plain;charset=${url.pathname === '/latin1' ? 'iso-8859-1' : 'utf-8'}`,
			})
			res.end(Buffer.from('Héllo wørld naïve', 'latin1'))
			return
	}

	storeOrEcho(req, res, url)
}

const storeOrEcho = (req: IncomingMessage, res: ServerResponse, url: URL): void => {
	if (url.pathname.startsWith('/storage/') && req.method === 'GET') {
		const item = storage.get(url.pathname)

		if (!item) {
			res.writeHead(404)
			res.end()
			return
		}

		res.writeHead(200, {
			'content-type': 'application/octet-stream',
			'content-length': item.length,
		})
		Readable.from(item.chunks).pipe(res)
		return
	}

	const chunks: Buffer[] = []
	req.on('data', (chunk: Buffer) => chunks.push(chunk))
	req.on('end', () => {
		if (url.pathname.startsWith('/storage/')) {
			const length = chunks.reduce((size, chunk) => size + chunk.length, 0)
			storage.set(url.pathname, { chunks, length })
			res.end(String(length))
			return
		}

		if (!sockets.has(req.socket)) {
			sockets.set(req.socket, ++socketCount)
		}

		res.writeHead(200, {
			'content-type': 'application/json',
			'x-method': req.method ?? '',
			'x-request-content-type': req.headers['content-type'] ?? 'NO',
		})
		res.end(
			JSON.stringify({
				method: req.method,
				path: req.url,
				headers: req.headers,
				body: Buffer.concat(chunks).toString('utf8'),
				socket: sockets.get(req.socket),
				clientCertificate: hasClientCertificate(req),
			}),
		)
	})
}

const hasClientCertificate = (req: IncomingMessage): boolean => {
	return req.socket instanceof TLSSocket && Object.keys(req.socket.getPeerCertificate()).length > 0
}

const writeChunks = (res: ServerResponse, chunks: Buffer[]): void => {
	res.writeHead(200, { 'content-type': 'text/plain' })
	const writeNext = (index: number): void => {
		const chunk = chunks[index]
		if (chunk === undefined) {
			res.end()
			return
		}

		res.write(chunk)
		setTimeout(() => writeNext(index + 1), 1)
	}
	writeNext(0)
}

const redirect = (res: ServerResponse, status: number, location: string): void => {
	res.writeHead(status, { location })
	res.end()
}

/** Like WPT's `status.py`: `code`, `text`, `type` and percent-encoded `content` bytes from the query. */
const statusResponse = (res: ServerResponse, url: URL): void => {
	const query = new Map(
		url.search
			.slice(1)
			.split('&')
			.map((pair) => {
				const [name = '', value = ''] = pair.split('=')
				return [name, percentDecode(value)] as const
			}),
	)
	const type = query.get('type')?.toString('latin1')

	res.writeHead(
		Number(query.get('code')?.toString() ?? 200),
		query.get('text')?.toString('latin1') ?? 'OK',
		type === undefined ? {} : { 'content-type': type },
	)
	res.end(query.get('content') ?? '')
}

const percentDecode = (value: string): Buffer =>
	Buffer.from(
		value.replace(/%([0-9a-f]{2})/gi, (_, hex: string) =>
			String.fromCharCode(Number.parseInt(hex, 16)),
		),
		'latin1',
	)

/** WPT `.asis` responses, written byte for byte to the socket by the raw server. */
const asisResponses: Record<string, string> = {
	'/headers':
		'HTTP/1.1 200 YAYAYAYA\r\nfoo-TEST: 1\r\nFOO-test: 2\r\n__Custom: token\r\nALSO-here: Mr. PB\r\newok: lego\r\n\r\n',
	'/header-content-length': 'HTTP/1.0 200 NANANA\r\nCONTENT-LENGTH:  0\r\n\r\n',
	'/header-content-length-twice':
		'HTTP/1.0 200 NANANA\r\nCONTENT-LENGTH:  0\r\ncontent-length:\t 0\r\n\r\n',
	'/headers-double-empty': 'HTTP/1.1 444 HI\r\ndouble-trouble:\r\ndouble-trouble:\r\n\r\n',
	'/headers-basic': 'HTTP/1.1 280 HELLO\r\nfoo-test: 1\r\nfoo-test: 2\r\nfoo-test: 3\r\n\r\n',
	'/headers-some-are-empty':
		'HTTP/1.0 200 MEH\r\nHEYA:\t \r\nHEYA: \v\f\r\nHEYA: 1\t\r\nHEYA:\r\nHEYA:\t\r\nHEYA: \t2\r\n\r\n',
	'/headers-www-authenticate':
		'HTTP/1.1 280 HELLO\r\nwww-authenticate: 1\r\nwww-authenticate: 2\r\nwww-authenticate: 3, 4\r\n\r\n',
}

const rawServer = createRawServer((socket) => {
	socket.once('data', (request: Buffer) => {
		const path = /^\S+ (\S+)/.exec(request.toString('latin1'))?.[1] ?? ''
		socket.end(
			asisResponses[path] ?? 'HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\n\r\n',
			'latin1',
		)
	})
})

const encodedResponse = (res: ServerResponse, url: URL): void => {
	const codings = url.searchParams.get('codings') ?? 'gzip'
	let bytes: Buffer = Buffer.from('compressed ✓')

	for (const [index, coding] of codings.split(',').entries()) {
		switch (coding.trim().toLowerCase()) {
			case 'gzip':
			case 'x-gzip':
				bytes = gzipSync(bytes)
				break
			case 'deflate':
				bytes = url.searchParams.has('raw') ? deflateRawSync(bytes) : deflateSync(bytes)
				break
			case 'br':
				bytes = brotliCompressSync(bytes)
				break
			case 'zstd':
				bytes = zstdCompressSync(bytes)
				break
		}

		if (index === 0 && url.searchParams.get('corrupt') === 'inner') {
			bytes = Buffer.from('corrupt')
		}
	}

	if (url.searchParams.get('corrupt') === 'outer') {
		bytes = Buffer.from('corrupt')
	}
	if (url.searchParams.has('empty')) {
		bytes = Buffer.alloc(0)
	}
	if (url.searchParams.has('trailing')) {
		bytes = Buffer.concat([bytes, Buffer.from('\n')])
	}

	res.writeHead(Number(url.searchParams.get('status') ?? 200), {
		'content-encoding': codings,
		'content-length': bytes.length,
		'content-type': 'text/plain;charset=utf-8',
	})
	res.end(bytes)
}

const address = (server: ReturnType<typeof createServer>, protocol: string): string => {
	return `${protocol}://127.0.0.1:${(server.address() as AddressInfo).port}`
}

const server = createServer(handler)
const second = createServer(handler)
const secure = createSecureServer(
	{
		key: readFileSync(new URL('./tls/key.pem', import.meta.url)),
		cert: readFileSync(new URL('./tls/cert.pem', import.meta.url)),
		requestCert: true,
		rejectUnauthorized: false,
	},
	handler,
)
const mismatched = createSecureServer(
	{
		key: readFileSync(new URL('./tls/other-key.pem', import.meta.url)),
		cert: readFileSync(new URL('./tls/other-cert.pem', import.meta.url)),
	},
	handler,
)

await Promise.all(
	[server, second, secure, mismatched, rawServer].map(
		(listener) => new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve)),
	),
)

otherURL = address(second, 'http')
parentPort?.postMessage({
	url: address(server, 'http'),
	otherURL,
	tlsURL: address(secure, 'https'),
	mismatchedTLSURL: address(mismatched, 'https'),
	rawURL: `http://127.0.0.1:${(rawServer.address() as AddressInfo).port}`,
})
