import type { Options as XMLHttpRequestOptions } from './options.js'
import { XMLHttpRequest as Implementation } from './xhr.js'

const XMLHttpRequest = Implementation
type XMLHttpRequest = Implementation

declare namespace XMLHttpRequest {
	export type Options = XMLHttpRequestOptions
}

export = XMLHttpRequest
