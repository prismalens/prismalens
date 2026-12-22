// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { OutgoingMessage } from "@prismalens/engine";
import type { PrismaService } from "../../core/prisma/prisma.service.js";
import { SIDE_QUESTION } from "../threads/side-question.js";

/** The branch link events are stored under, apart from the run's own numbering. */
export const TREE_BRANCH = "tree";

/** A person's fork and a side question also carry `parentId`; neither was started by an agent. */
export const NOT_AGENT_STARTED = ["fork", SIDE_QUESTION];

/** Threads that count for the agent that started them: a promoted one is the person's own (#1334 L8). */
export const AGENT_STARTED = {
	parentId: { not: null },
	promotedAt: null,
	OR: [{ role: null }, { role: { notIn: NOT_AGENT_STARTED } }],
};

/** The thread's path in the app: what an agent shows the user, never an id alone. */
export function threadLink(row: {
	id: string;
	incidentId: string | null;
	scheduleId: string | null;
}): string {
	if (row.incidentId) return `/threads/${row.id}`;
	if (row.scheduleId) return `/schedules/${row.scheduleId}/runs/${row.id}`;
	return `/threads/${row.id}`;
}

/** A thread's message as its receiver's agent gets it: from the thread that sent it, a child when the receiver started it. */
export async function treeMessageText(
	prisma: Pick<PrismaService, "investigation">,
	m: { fromId: string; toId: string; text: string; type?: string },
): Promise<OutgoingMessage> {
	// A stop notice is PrismaLens's own line, not the stopped thread's words.
	if (m.type === "notice")
		return { text: `[PrismaLens] ${m.text}`, origin: { kind: "system" } };
	const from = await prisma.investigation.findUnique({
		where: { id: m.fromId },
		select: {
			id: true,
			title: true,
			incidentId: true,
			scheduleId: true,
			parentId: true,
			role: true,
		},
	});
	if (!from) return { text: m.text, origin: { kind: "thread", id: m.fromId } };
	// A person's fork or side question has a parent too, but no agent started it.
	const started =
		from.parentId === m.toId && !NOT_AGENT_STARTED.includes(from.role ?? "");
	return {
		text: m.text,
		origin: {
			kind: started ? "child" : "thread",
			id: from.id,
			name: from.title?.trim().slice(0, 200) || "a thread",
			link: threadLink(from),
		},
	};
}
