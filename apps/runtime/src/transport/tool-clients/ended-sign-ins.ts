// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { open, readFile } from "node:fs/promises";
import { z } from "zod";
import { now } from "../../host/clock.js";
import { rename } from "../../host/config/held-files.js";
import { homeTree } from "../../host/config/index.js";
import { UNUSED_DAYS } from "./grant.js";

const REASONS = ["disconnected", "unused", "token_reused", "reset"] as const;

const FileSchema = z.object({
	version: z.literal(1),
	ended: z.record(
		z.string(),
		z.object({ at: z.number(), reason: z.enum(REASONS) }),
	),
});

export type EndedReason = (typeof REASONS)[number];
export type Ended = z.infer<typeof FileSchema>["ended"];

/** Past this, a sign-in in a restored database is off by its age alone. */
const KEEP_MS = (UNUSED_DAYS + 1) * 86_400_000;

/**
 * The sign-ins that ended, in a file apart from the database, so a database put back from a backup
 * can't bring a disconnected app to life. Holds ids only, never a code or token.
 */
export class EndedSignIns {
	/** One write at a time, or two that end together would lose one. */
	private last: Promise<void> = Promise.resolve();

	constructor(private readonly path: () => string = homeTree.endedAppSignIns) {}

	/** Null: there is no file. Throws when there is one that can't be read. */
	async read(): Promise<Ended | null> {
		let text: string;
		try {
			text = await readFile(this.path(), "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
			throw error;
		}
		return FileSchema.parse(JSON.parse(text)).ended;
	}

	/** On disk when this resolves. A file that can't be read is left as it is: the next start then ends every sign-in. */
	add(signInId: string, reason: EndedReason): Promise<void> {
		const added = this.last.then(async () =>
			this.write({ ...(await this.read()), [signInId]: { at: now(), reason } }),
		);
		this.last = added.catch(() => undefined);
		return added;
	}

	async write(ended: Ended): Promise<void> {
		const oldest = now() - KEEP_MS;
		const kept = Object.fromEntries(
			Object.entries(ended).filter(([, e]) => e.at > oldest),
		);
		const path = this.path();
		const next = `${path}.next`;
		const file = await open(next, "w", 0o600);
		try {
			await file.writeFile(JSON.stringify({ version: 1, ended: kept }));
			await file.sync();
		} finally {
			await file.close();
		}
		await rename(next, path);
	}
}
