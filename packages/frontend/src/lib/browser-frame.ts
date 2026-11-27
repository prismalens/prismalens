// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

type Size = { width: number; height: number };

/** Where an `object-contain object-top` image draws its frame inside its box. */
export function containedBox(box: Size, frame: Size) {
	const scale = Math.min(box.width / frame.width, box.height / frame.height);
	return { left: (box.width - frame.width * scale) / 2, top: 0, scale };
}

/** The frame pixel under a point in the box, or null off the drawn image. */
export function toFrame(
	p: { x: number; y: number },
	box: Size,
	frame: Size,
): { x: number; y: number } | null {
	const { left, top, scale } = containedBox(box, frame);
	const x = (p.x - left) / scale;
	const y = (p.y - top) / scale;
	if (!(x >= 0 && y >= 0 && x <= frame.width && y <= frame.height)) return null;
	return { x, y };
}
