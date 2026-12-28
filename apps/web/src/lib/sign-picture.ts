// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Twice the largest place a sign stands in, on a dense screen. */
const SIDE = 128;

/** A picture cut to a small square, as the `data:` URL its project keeps; null when this browser can't read it. */
export async function signPicture(file: File): Promise<string | null> {
	const url = URL.createObjectURL(file);
	try {
		// An <img>, not createImageBitmap: an SVG has no size of its own there.
		const img = new Image();
		img.src = url;
		await img.decode();
		const w = img.naturalWidth || SIDE;
		const h = img.naturalHeight || SIDE;
		const cut = Math.min(w, h);
		const canvas = document.createElement("canvas");
		canvas.width = SIDE;
		canvas.height = SIDE;
		canvas
			.getContext("2d")
			?.drawImage(
				img,
				(w - cut) / 2,
				(h - cut) / 2,
				cut,
				cut,
				0,
				0,
				SIDE,
				SIDE,
			);
		// A browser that can't write WebP answers with a PNG, which is accepted too.
		return canvas.toDataURL("image/webp", 0.9);
	} catch {
		return null;
	} finally {
		URL.revokeObjectURL(url);
	}
}
