import { expect, it } from 'vitest'
import { trimCharacters } from '#lib/trim.js'

it.each([
	['', ''],
	[' \t ', ''],
	['a', 'a'],
	['\t a \tb\t ', 'a \tb'],
	['\na\n', '\na\n'],
])('trims %j to %j', (value, expected) => {
	expect(trimCharacters(value, '\t ')).toBe(expected)
})

it('stays fast on long inner runs', () => {
	const value = `a${' '.repeat(1_000_000)}b`
	const startedAt = performance.now()

	expect(trimCharacters(value, ' ')).toBe(value)
	expect(performance.now() - startedAt).toBeLessThan(1000)
})
