// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type FileHandle, open } from "node:fs/promises";
import { join } from "node:path";
import type { AttachmentRef, CanonicalEvent } from "@prismalens/wire";
import { imageSize } from "image-size";
import { homeTree } from "../../host/config/index.js";

/** A picture's header, a camera's metadata before it included, fits in this. */
const HEAD_BYTES = 512 * 1024;
const KEPT = 2_000;

type Size = Required<Pick<AttachmentRef, "width" | "height">>;

/** A stored file never changes, so neither does what was measured; null for one no size is in. */
const measured = new Map<string, Size | null>();

/** How large a stored picture shows, so the page can keep its place before it loads. */
export async function pictureSize(file: {
	id: string;
	mimeType: string;
}): Promise<Size | undefined> {
	if (!file.mimeType.startsWith("image/")) return undefined;
	const known = measured.get(file.id);
	if (known !== undefined) return known ?? undefined;
	const head = await headOf(join(homeTree.attachments(), file.id));
	if (!head) return undefined;
	const size = sizeIn(head);
	if (measured.size >= KEPT)
		measured.delete(measured.keys().next().value as string);
	measured.set(file.id, size);
	return size ?? undefined;
}

/** A stored message with the size of each picture sent before sizes were kept with it. */
export async function withPictureSizes(
	event: CanonicalEvent,
): Promise<CanonicalEvent> {
	if (event.kind !== "operator_message" && event.kind !== "message_queued")
		return event;
	if (!event.attachments?.length) return event;
	return {
		...event,
		attachments: await Promise.all(
			event.attachments.map(async (a) =>
				a.width ? a : { ...a, ...(await pictureSize(a)) },
			),
		),
	};
}

async function headOf(path: string): Promise<Buffer | null> {
	let file: FileHandle | undefined;
	try {
		file = await open(path, "r");
		const { buffer, bytesRead } = await file.read(
			Buffer.alloc(HEAD_BYTES),
			0,
			HEAD_BYTES,
			0,
		);
		return buffer.subarray(0, bytesRead);
	} catch {
		return null;
	} finally {
		await file?.close();
	}
}

function sizeIn(head: Buffer): Size | null {
	try {
		const { width, height, orientation } = imageSize(head);
		if (!width || !height) return null;
		// A browser turns a photo as its camera noted; from 5 on, that swaps the sides.
		return (orientation ?? 1) >= 5
			? { width: height, height: width }
			: { width, height };
	} catch {
		return null;
	}
}
