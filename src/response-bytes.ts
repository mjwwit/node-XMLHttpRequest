/** Joins into a fresh, unpooled buffer that the sync worker can transfer instead of copy. */
export const joinChunks = (chunks: Buffer[], size: number): Buffer<ArrayBuffer> => {
	const bytes = Buffer.alloc(size)
	let offset = 0
	for (const chunk of chunks) {
		offset += chunk.copy(bytes, offset)
	}

	return bytes
}

export const responseTooLarge = (): Error => new Error('Response exceeds maxResponseSize')
