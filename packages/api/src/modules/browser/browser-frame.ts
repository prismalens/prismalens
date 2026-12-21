// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The pixel size a JPEG's frame header declares, or null when it has none. */
export function jpegSize(
	base64: string,
): { width: number; height: number } | null {
	const b = Buffer.from(base64, "base64");
	if (b[0] !== 0xff || b[1] !== 0xd8) return null;
	for (let i = 2; i + 9 < b.length; i += 2 + b.readUInt16BE(i + 2)) {
		if (b[i] !== 0xff) return null;
		const marker = b[i + 1] ?? 0;
		// SOF0 to SOF15, leaving out DHT, JPG and DAC.
		if (
			marker >= 0xc0 &&
			marker <= 0xcf &&
			![0xc4, 0xc8, 0xcc].includes(marker)
		)
			return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
	}
	return null;
}
