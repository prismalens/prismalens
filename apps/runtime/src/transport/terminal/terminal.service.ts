// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { stat } from "node:fs/promises";
import type { Server } from "node:http";
import { join } from "node:path";
import { RunWorkspaceSchema } from "@prismalens/wire";
import type { Request } from "express";
import type { DeviceConnections } from "../../host/access/device-connections.js";
import type { OperatorResolver } from "../../host/access/operator.resolver.js";
import { getOrCreateAuthSecret } from "../../host/config/index.js";
import { atStop } from "../../host/lifetime.js";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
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

export class TerminalService {
	readonly gate = new TerminalGate({
		secret: () => getOrCreateAuthSecret(),
		devOrigin: devOrigin(),
	});
	private pty?: Promise<PtyFactory | null>;
	private sockets?: TerminalSocketServer;

	constructor(
		private readonly operator: OperatorResolver,
		private readonly prisma: PrismaService,
		private readonly connections: DeviceConnections,
	) {}

	/** A thread's recorded workspace, or a local project's folder or `member` repository; null for anything else. */
	async folderOf(place: {
		thread: string | null;
		project: string | null;
		member?: string | null;
	}): Promise<string | null> {
		let dir: string | null = null;
		if (place.thread) {
			const run = await this.prisma.thread.findUnique({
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
					members: { select: { id: true, path: true } },
				},
			});
			if (repo?.sourceKind === "folder")
				dir = place.member
					? (repo.members.find((m) => m.id === place.member)?.path ?? null)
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
			connections: this.connections,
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

	readonly lifetime = atStop(() => this.sockets?.closeAll());
}
