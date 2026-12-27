// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Controller } from "@nestjs/common";
import { Implement, implement, ORPCError } from "@orpc/nest";
import {
	CanonicalEventSchema,
	type RunWorkspace,
	RunWorkspaceSchema,
	threadFilesContract,
} from "@prismalens/contracts";
import { namedWorkspace } from "../../core/harness/git-credential.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import { safeParseJsonObject } from "../../shared/utils/json-utils.js";
import {
	editedThreadFiles,
	listThreadFolder,
	readThreadFile,
	searchThreadFiles,
} from "./thread-files.js";

/** The Files tab's reads: any paired device sees what the computer the agent works on has. */
@Controller()
export class ThreadFilesController {
	constructor(private readonly prisma: PrismaService) {}

	@Implement(threadFilesContract)
	threadFiles() {
		return {
			list: implement(threadFilesContract.list).handler(async ({ input }) => {
				const ws = await this.workspaceOf(input.id);
				return ws
					? listThreadFolder(ws, input)
					: { state: "unavailable" as const, reason: "gone" as const };
			}),
			search: implement(threadFilesContract.search).handler(
				async ({ input }) => {
					const ws = await this.workspaceOf(input.id);
					return ws ? searchThreadFiles(ws, input.q) : { files: [], total: 0 };
				},
			),
			edited: implement(threadFilesContract.edited).handler(
				async ({ input }) => {
					const ws = await this.workspaceOf(input.id);
					if (!ws) return { files: [] };
					const rows = await this.prisma.threadEvent.findMany({
						where: {
							threadId: input.id,
							OR: [
								{ event: { contains: '"kind":"agent_step"' } },
								{ event: { contains: '"kind":"tool_result"' } },
							],
						},
						orderBy: { seq: "asc" },
						select: { event: true },
					});
					return editedThreadFiles(
						ws,
						rows.flatMap((r) => {
							const e = CanonicalEventSchema.safeParse(JSON.parse(r.event));
							return e.success ? [e.data] : [];
						}),
					);
				},
			),
			read: implement(threadFilesContract.read).handler(async ({ input }) => {
				const ws = await this.workspaceOf(input.id);
				return ws
					? readThreadFile(ws, input)
					: { state: "unavailable" as const, reason: "gone" as const };
			}),
		};
	}

	/** The folders by the names the app shows them under; null before the thread has one. */
	private async workspaceOf(id: string): Promise<RunWorkspace | null> {
		const thread = await this.prisma.thread.findUnique({
			where: { id },
			select: { workspace: true },
		});
		if (!thread)
			throw new ORPCError("NOT_FOUND", { message: `Thread ${id} not found` });
		const ws = RunWorkspaceSchema.safeParse(
			safeParseJsonObject(thread.workspace),
		);
		return ws.success ? namedWorkspace(ws.data) : null;
	}
}
