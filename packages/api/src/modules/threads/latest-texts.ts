// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { stepText } from "../../core/live/step-text.js";
import type { PrismaService } from "../../core/prisma/prisma.service.js";

/** Each thread's latest agent sentence; a thread with none is absent. */
export async function latestTexts(
	prisma: PrismaService,
	ids: string[],
): Promise<Map<string, string>> {
	const found = await Promise.all(
		ids.map((id) =>
			prisma.investigationEvent.findFirst({
				where: {
					foldedBy: null,
					investigationId: id,
					AND: [
						{ event: { contains: '"kind":"agent_step"' } },
						{ NOT: { event: { contains: '"text":""' } } },
					],
				},
				orderBy: { seq: "desc" },
				select: { investigationId: true, event: true },
			}),
		),
	);
	const texts = new Map<string, string>();
	for (const e of found) {
		const text = e ? stepText(e.event) : null;
		if (e && text) texts.set(e.investigationId, text);
	}
	return texts;
}
