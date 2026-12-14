// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { verifyDmg } from "./dmg-update.js";

// Several stream chunks long, so a check that reads only the first one fails.
const image = Buffer.alloc(3 * 1024 * 1024 + 7, "dmg");
const published = {
	sha512: createHash("sha512").update(image).digest("base64"),
	size: image.length,
};
const mismatch = new Error("The disk image does not match the published checksum.");

let root: string;
beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), "pl-dmg-"));
});
afterAll(() => {
	rmSync(root, { recursive: true, force: true });
});

function downloaded(name: string, bytes: Buffer): string {
	const path = join(root, name);
	writeFileSync(path, bytes);
	return path;
}

describe("verifyDmg", () => {
	it("resolves for a file with the published SHA-512 and size", async () => {
		await expect(verifyDmg(downloaded("exact.dmg", image), published)).resolves.toBeUndefined();
	});

	it("rejects a file whose hash matches but whose size does not", async () => {
		const path = downloaded("size.dmg", image);
		await expect(verifyDmg(path, { ...published, size: published.size + 1 })).rejects.toEqual(mismatch);
	});

	it("rejects a file of the published size whose last byte differs", async () => {
		const bytes = Buffer.from(image);
		bytes[bytes.length - 1] ^= 1;
		await expect(verifyDmg(downloaded("hash.dmg", bytes), published)).rejects.toEqual(mismatch);
	});

	it("rejects a truncated download", async () => {
		const path = downloaded("short.dmg", image.subarray(0, image.length - 1));
		await expect(verifyDmg(path, published)).rejects.toEqual(mismatch);
	});
});
