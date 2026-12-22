import XHR = require('xmlhttprequest-ssl')

const opts: XHR.Options = { syncPolicy: 'enabled' }
const xhr: XHR = new XHR(opts)
const dom: globalThis.XMLHttpRequest = xhr
const ctor: typeof globalThis.XMLHttpRequest = XHR.XMLHttpRequest

void dom
void ctor
