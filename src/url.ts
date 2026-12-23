export const isHttpURL = (url: URL): boolean => {
	return url.protocol === 'http:' || url.protocol === 'https:'
}

/** The URL as `responseURL` exposes it: without its fragment. */
export const responseURL = (url: URL): string => {
	const result = new URL(url)
	result.hash = ''

	return result.href
}

export const withoutCredentials = (url: URL): URL => {
	const result = new URL(url)
	result.username = ''
	result.password = ''

	return result
}
