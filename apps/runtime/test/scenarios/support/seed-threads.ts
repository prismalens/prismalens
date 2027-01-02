// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { ScenarioApp } from "./scenario-app.js";

const CHUNK = 100;

/**
 * Writes `total` finished threads as rows, without running an agent. The first `chats` belong to no
 * project and can take a follow-up; the rest are spread over `projectIds`. Returns the chats' ids.
 */
export async function seedFinishedThreads(
	db: Awaited<ReturnType<ScenarioApp["prisma"]>>,
	opts: { total: number; chats: number; projectIds: string[]; home: string },
): Promise<string[]> {
	const ids = Array.from({ length: opts.total }, () => randomUUID());
	const at = new Date(Date.now() - 60 * 60_000);
	const rows = ids.map((id, i) => {
		const chat = i < opts.chats;
		const cwd = join(opts.home, "state", "runs", id, "unmapped");
		if (chat) mkdirSync(cwd, { recursive: true });
		return {
			id,
			status: "completed",
			title: `Seeded thread ${i + 1}`,
			harness: "claude-code",
			triggerType: "manual",
			accessLevel: "full-access",
			repositoryId: chat
				? null
				: (opts.projectIds[i % opts.projectIds.length] as string),
			workspace: chat
				? JSON.stringify({
						layout: "unmapped",
						cwd,
						repos: [],
						toolsServer: "prismalens",
						compare: [],
					})
				: null,
			startedAt: at,
			completedAt: at,
			lastActivityAt: at,
			createdAt: at,
		};
	});
	for (let i = 0; i < rows.length; i += CHUNK)
		await db.thread.createMany({ data: rows.slice(i, i + CHUNK) });
	return ids.slice(0, opts.chats);
}
