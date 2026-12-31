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
import { storedScripts } from "../../projects/repositories/project-scripts.js";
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

const SCRIPTS_OF = { metadata: true, overrides: true } as const;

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

	/**
	 * A thread's recorded workspace, or a local project's folder; null for anything else. With a
	 * script it is that script's own folder there, or `"missing"`.
	 */
	async folderOf(place: {
		thread: string | null;
		project: string | null;
		script?: string | null;
		member?: string | null;
	}): Promise<string | null | "missing"> {
		const at = place.thread
			? await this.threadPlace(place.thread)
			: place.project
				? await this.projectPlace(place.project)
				: null;
		const folder =
			at?.repo && place.script
				? storedScripts(at.repo).find((s) => s.id === place.script)?.folder
				: undefined;
		const memberId = folder?.memberId ?? place.member;
		const base = memberId ? at?.member(memberId) : at?.dir;
		const dir = base && folder?.path ? join(base, folder.path) : base;
		if (dir && (await isDirectory(dir))) return dir;
		return place.script ? "missing" : null;
	}

	private async threadPlace(id: string) {
		const run = await this.prisma.thread.findUnique({
			where: { id },
			select: { workspace: true, repository: { select: SCRIPTS_OF } },
		});
		const ws = run?.workspace
			? RunWorkspaceSchema.safeParse(JSON.parse(run.workspace)).data
			: null;
		return {
			dir: ws?.cwd ?? null,
			repo: run?.repository,
			member: (id: string) =>
				ws?.repos.find((r) => r.memberId === id)?.dir ?? null,
		};
	}

	private async projectPlace(id: string) {
		const repo = await this.prisma.repository.findUnique({
			where: { id },
			select: {
				sourceKind: true,
				url: true,
				subPath: true,
				members: { select: { id: true, path: true } },
				...SCRIPTS_OF,
			},
		});
		if (repo?.sourceKind !== "folder") return null;
		return {
			dir: repo.subPath ? join(repo.url, repo.subPath) : repo.url,
			repo,
			member: (id: string) =>
				repo.members.find((m) => m.id === id)?.path ?? null,
		};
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
