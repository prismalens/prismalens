// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { jpegSize } from "./browser-frame.js";

/** SOI, an APP0 and a DHT segment, then the frame header `marker` for 900x563. */
const jpeg = (marker: number) =>
	Buffer.from([
		0xff, 0xd8,
		0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46,
		0xff, 0xc4, 0x00, 0x03, 0x00,
		0xff, marker, 0x00, 0x0b, 0x08, 0x02, 0x33, 0x03, 0x84, 0x01, 0x01, 0x11, 0x00,
	]).toString("base64");

describe("jpegSize", () => {
	it.each([0xc0, 0xc2])("Given a frame header 0x%s after other segments, Then it reads 900x563", (marker) => {
		expect(jpegSize(jpeg(marker))).toStrictEqual({ width: 900, height: 563 });
	});

	it("Given bytes that are not a JPEG, or a JPEG with no frame header, Then it is null", () => {
		expect(jpegSize(Buffer.from("not a jpeg at all").toString("base64"))).toBe(null);
		expect(jpegSize(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46, 0xff, 0xd9, 0, 0]).toString("base64"))).toBe(null);
	});
});
