// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import * as clock from "../../core/clock.js";
import { liveChanges } from "../../core/live/live-changes.js";
import type { PrismaService } from "../../core/prisma/prisma.service.js";

/** pl_tell_user: an unread `note` event, so Home lists it until the user reads it. */
export async function leaveNote(
	prisma: Pick<PrismaService, "investigation" | "attentionEvent">,
	threadId: string,
	text: string,
): Promise<{ noteId: string } | { error: string }> {
	const thread = await prisma.investigation.findUnique({
		where: { id: threadId },
		select: { eventOrdinal: true, eventGeneration: true },
	});
	if (!thread) return { error: "This thread is gone." };
	const note = await prisma.attentionEvent.create({
		data: {
			investigationId: threadId,
			kind: "note",
			detail: text,
			ordinal: thread.eventOrdinal,
			generation: thread.eventGeneration,
			notify: false,
			createdAt: clock.date(),
		},
		select: { id: true },
	});
	liveChanges.noteTopic("attention");
	return { noteId: note.id };
}
