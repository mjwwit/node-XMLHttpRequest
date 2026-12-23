import { channel } from 'node:diagnostics_channel'
import type { RequestData } from './transport.js'
import { withoutCredentials } from './url.js'
import type { XMLHttpRequest } from './xhr.js'

/** Tells diagnostics subscribers why a request failed, which the standard `error` event can't. */
export const publishError = (
	xhr: XMLHttpRequest,
	{ method, url }: RequestData,
	error: unknown,
): void => {
	if (errorChannel.hasSubscribers) {
		errorChannel.publish({ xhr, method, url: withoutCredentials(new URL(url)).href, error })
	}
}

const errorChannel = channel('xmlhttprequest-ssl:error')
