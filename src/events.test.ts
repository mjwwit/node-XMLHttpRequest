import { expect, it, vi } from 'vitest'
import { fireProgressEvent, ProgressEvent, RequestEventTarget } from '#lib/events.js'

it('dispatches real events with target and progress fields', () => {
	const target = new RequestEventTarget()
	let seen: Event | undefined
	target.addEventListener('progress', (event) => {
		seen = event
	})

	fireProgressEvent(target, 'progress', 2, 4)

	expect(seen).toBeInstanceOf(Event)
	expect(seen).toMatchObject({
		target,
		type: 'progress',
		loaded: 2,
		total: 4,
		lengthComputable: true,
	})
})

it('preserves handler registration order, replacement and removal', () => {
	const target = new RequestEventTarget()
	const order: number[] = []
	target.onload = () => order.push(1)
	const listener = () => order.push(2)
	target.addEventListener('load', listener)
	target.addEventListener('load', listener)
	target.onload = () => order.push(3)

	fireProgressEvent(target, 'load')

	expect(order).toEqual([3, 2])

	target.onload = null
	target.removeEventListener('load', listener)

	fireProgressEvent(target, 'load')

	expect(order).toEqual([3, 2])
	expect(target.dispatchEvent(new ProgressEvent('load'))).toBe(true)
})

it('keeps object handlers like Node event targets and ignores them on dispatch', () => {
	const target = new RequestEventTarget()
	const handler = { handleEvent: vi.fn<() => void>() }
	target.onload = handler as unknown as typeof target.onload

	expect(target.onload).toBe(handler)

	fireProgressEvent(target, 'load')

	expect(handler.handleEvent).not.toHaveBeenCalled()

	target.onload = 'handler' as unknown as typeof target.onload

	expect(target.onload).toBeNull()
})

it('passes the event init through to Event', () => {
	const event = new ProgressEvent('progress', {
		bubbles: true,
		cancelable: true,
		composed: true,
		lengthComputable: true,
		loaded: 1,
		total: 2,
	})

	expect(event).toMatchObject({
		bubbles: true,
		cancelable: true,
		composed: true,
		lengthComputable: true,
		loaded: 1,
		total: 2,
	})
})

it('converts progress init members like WebIDL double and boolean', () => {
	const event = new ProgressEvent('progress', {
		lengthComputable: 'yes' as unknown as boolean,
		loaded: 1.9,
		total: '7' as unknown as number,
	})

	expect([event.lengthComputable, event.loaded, event.total]).toEqual([true, 1.9, 7])
	expect(new ProgressEvent('progress', { loaded: -1 }).loaded).toBe(-1)
	expect(new ProgressEvent('progress', null)).toMatchObject({ loaded: 0, total: 0 })
	for (const value of [NaN, Infinity, -Infinity]) {
		expect(() => new ProgressEvent('progress', { total: value })).toThrow(TypeError)
	}
})

it('keeps event dispatch helpers off the public event target', () => {
	expect('emit' in new RequestEventTarget()).toBe(false)
})
