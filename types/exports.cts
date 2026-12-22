import XMLHttpRequest = require('xmlhttprequest-ssl')
const constructor: typeof globalThis.XMLHttpRequest = XMLHttpRequest
const named: typeof globalThis.XMLHttpRequest = XMLHttpRequest.XMLHttpRequest
const options: XMLHttpRequest.Options = { syncPolicy: 'enabled' }
const instance: XMLHttpRequest = new XMLHttpRequest(options)
void constructor
void named
void instance
