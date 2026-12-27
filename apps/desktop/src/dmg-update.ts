// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import type { UpdateInfo } from "builder-util-runtime";
import type { Session } from "electron";
import { rename, rm } from "prismalens/host/config/held-files";

export type DiskImage = {
	name: string;
	url: string;
	sha512: string;
	size: number;
};

export function diskImage(
	{ version, files }: UpdateInfo,
	feed: string | null,
): DiskImage | null {
	const name = `PrismaLens-${version}-mac-arm64-unsigned.dmg`;
	const file = files.find((entry) => entry.url === name);
	if (
		!file?.size ||
		!Number.isSafeInteger(file.size) ||
		file.size < 1 ||
		!file.sha512 ||
		/[/\\]/.test(name)
	)
		return null;
	const base =
		feed ??
		`https://github.com/prismalens/prismalens/releases/download/v${version}`;
	return {
		name,
		url: new URL(name, `${base.replace(/\/$/, "")}/`).href,
		sha512: file.sha512,
		size: file.size,
	};
}

export async function verifyDmg(
	path: string,
	expected: Pick<DiskImage, "sha512" | "size">,
): Promise<void> {
	const hash = createHash("sha512");
	const stream = createReadStream(path);
	for await (const chunk of stream) hash.update(chunk);
	if (
		stream.bytesRead !== expected.size ||
		hash.digest("base64") !== expected.sha512
	)
		throw new Error("The disk image does not match the published checksum.");
}

export async function downloadDmg(
	image: DiskImage,
	downloads: string,
	sessions: { fromPartition: (partition: string) => Session },
): Promise<string> {
	const session = sessions.fromPartition(`update-${randomUUID()}`);
	const directory = await mkdtemp(join(downloads, "PrismaLens-"));
	const path = join(directory, image.name);
	const partial = `${path}.part`;
	try {
		await new Promise<void>((resolve, reject) => {
			session.once("will-download", (_event, item) => {
				item.setSavePath(partial);
				item.on("updated", (_event, state) => {
					if (state !== "interrupted") return;
					reject(new Error("Disk image download interrupted."));
					item.cancel();
				});
				item.once("done", (_event, state) => {
					if (state === "completed") resolve();
					else reject(new Error(`Disk image download ${state}.`));
				});
			});
			session.downloadURL(image.url);
		});
		await verifyDmg(partial, image);
		await rename(partial, path);
		return path;
	} catch (error) {
		await rm(partial, { force: true });
		throw error;
	}
}
