// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The headers of small pictures of a given size, enough for a type and a size to be read. */
const u16 = (n: number) => [n >> 8, n & 255];
const u32 = (n: number) => [...u16(n >>> 16), ...u16(n & 0xffff)];
const le = (n: number, bytes: number) =>
	Array.from({ length: bytes }, (_, i) => (n >> (8 * i)) & 255);
const ascii = (s: string) => [...Buffer.from(s, "latin1")];

export const png = (w: number, h: number) =>
	Buffer.from([
		0x89,
		...ascii("PNG\r\n\x1a\n"),
		...u32(13),
		...ascii("IHDR"),
		...u32(w),
		...u32(h),
		8,
		6,
		0,
		0,
		0,
		...u32(0),
	]);

export const gif = (w: number, h: number) =>
	Buffer.from([...ascii("GIF89a"), ...le(w, 2), ...le(h, 2), 0, 0, 0, 0x3b]);

/** `orientation`: the camera's note (EXIF) on how to turn it. */
export function jpeg(w: number, h: number, orientation?: number) {
	const tiff = [
		...ascii("II"),
		...le(42, 2),
		...le(8, 4),
		...le(1, 2),
		...le(0x0112, 2),
		...le(3, 2),
		...le(1, 4),
		...le(orientation ?? 0, 2),
		0,
		0,
		...le(0, 4),
	];
	const exif = [...ascii("Exif\0\0"), ...tiff];
	return Buffer.from([
		0xff,
		0xd8,
		...(orientation ? [0xff, 0xe1, ...u16(exif.length + 2), ...exif] : []),
		0xff,
		0xc0,
		...u16(17),
		8,
		...u16(h),
		...u16(w),
		3,
		1,
		0x11,
		0,
		2,
		0x11,
		1,
		3,
		0x11,
		1,
		0xff,
		0xd9,
	]);
}

export function webp(w: number, h: number) {
	const body = [
		...ascii("WEBPVP8X"),
		...le(10, 4),
		0,
		0,
		0,
		0,
		...le(w - 1, 3),
		...le(h - 1, 3),
	];
	return Buffer.from([...ascii("RIFF"), ...le(body.length, 4), ...body]);
}
