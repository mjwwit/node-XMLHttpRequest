/** Copies `sources` into an object without a prototype, so keys like `__proto__` or `constructor` stay plain data. */
export const nullPrototypeObject = <T extends object>(...sources: Partial<T>[]): T => {
	return Object.assign(Object.create(null) as T, ...sources)
}
