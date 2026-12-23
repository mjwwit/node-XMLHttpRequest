/** Trims any of `characters` from both ends in linear time; a `[…]+$` regex is quadratic on long inner runs. */
export const trimCharacters = (value: string, characters: string): string => {
	let start = 0
	let end = value.length
	while (start < end && characters.includes(value.charAt(start))) {
		start++
	}
	while (end > start && characters.includes(value.charAt(end - 1))) {
		end--
	}

	return value.slice(start, end)
}
