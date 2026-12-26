// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { stat } from "node:fs/promises";
import type { Server } from "node:http";
import { join } from "node:path";
import { Injectable, type OnApplicationShutdown } from "@nestjs/common";
import { getOrCreateAuthSecret } from "@prismalens/config";
import { RunWorkspaceSchema } from "@prismalens/contracts";
import type { Request } from "express";
import { OperatorResolver } from "../../core/auth/operator.resolver.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import {
	defaultShell,
	loadPtyFactory,
	type PtyFactory,
	shellEnv,
} from "./pty.js";
import { TerminalGate } from "./terminal-gate.js";
import { devOrigin } from "./terminal-key-issue.js";
import { TerminalSocketServer } from "./terminal-socket.js";

const isDirectory = (dir: string) =>
	stat(dir).then(
		(s) => s.isDirectory(),
		() => false,
	);

@Injectable()
export class TerminalService implements OnApplicationShutdown {
	readonly gate = new TerminalGate({
		secret: () => getOrCreateAuthSecret(),
		devOrigin: devOrigin(),
	});
	private pty?: Promise<PtyFactory | null>;
	private sockets?: TerminalSocketServer;

	constructor(
		private readonly operator: OperatorResolver,
		private readonly prisma: PrismaService,
	) {}

	/** A thread's recorded workspace, or a local project's folder or one repository of it; null for anything else. */
	async folderOf(place: {
		thread: string | null;
		project: string | null;
		member: string | null;
	}): Promise<string | null> {
		let dir: string | null = null;
		if (place.thread) {
			const run = await this.prisma.investigation.findUnique({
				where: { id: place.thread },
				select: { workspace: true },
			});
			dir = run?.workspace
				? (RunWorkspaceSchema.safeParse(JSON.parse(run.workspace)).data?.cwd ??
					null)
				: null;
		} else if (place.project) {
			const repo = await this.prisma.repository.findUnique({
				where: { id: place.project },
				select: {
					sourceKind: true,
					url: true,
					subPath: true,
					members: {
						where: { id: place.member ?? "" },
						select: { path: true },
					},
				},
			});
			if (repo?.sourceKind === "folder")
				dir = place.member
					? (repo.members[0]?.path ?? null)
					: repo.subPath
						? join(repo.url, repo.subPath)
						: repo.url;
		}
		return dir && (await isDirectory(dir)) ? dir : null;
	}

	loadPty(): Promise<PtyFactory | null> {
		this.pty ??= loadPtyFactory();
		return this.pty;
	}

	/** Called once the server listens; upgrades for other paths are left alone. */
	attach(server: Server): void {
		this.sockets = new TerminalSocketServer({
			gate: this.gate,
			authenticate: async (req) =>
				(await this.operator.resolve(req as Request))?.device ?? null,
			loadPty: () => this.loadPty(),
			shell: () => defaultShell(),
			folder: (place) => this.folderOf(place),
			env: () => shellEnv(),
		});
		// Nothing else upgrades; an unknown or malformed target is dropped, never left hanging.
		server.on("upgrade", (req, socket, head) => {
			if (!this.sockets?.handleUpgrade(req, socket, head)) socket.destroy();
		});
	}

	onApplicationShutdown(): void {
		this.sockets?.closeAll();
	}
}
