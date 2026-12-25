// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { stat } from "node:fs/promises";
import {
	Injectable,
	type OnApplicationBootstrap,
	type OnModuleDestroy,
} from "@nestjs/common";
import { ORPCError } from "@orpc/server";
import { hostNameReaches } from "@prismalens/agent-host";
import {
	type InvestigationJobData,
	type RunningCommand,
	RunWorkspaceSchema,
} from "@prismalens/contracts";
import type { ThreadCommand } from "@prismalens/database";
import { prismalensLaunchPolicy } from "@prismalens/engine";
import { Logger } from "@prismalens/logger";
import * as clock from "../../core/clock.js";
import { HarnessService } from "../../core/harness/harness.service.js";
import {
	holdWorkspace,
	releaseWorkspaceHold,
} from "../../core/harness/run-worktree.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import {
	isScratchOf,
	makeScratch,
	startedByOf,
} from "../../infrastructure/dispatch/investigation-run.js";
import { safeParseJsonObject } from "../../shared/utils/json-utils.js";
import type { CommandView } from "../gateway/tools/commands.js";
import {
	type CommandResult,
	clearCommandFiles,
	commandDir,
	isRunning,
	killCommand,
	launchCommand,
	readResult,
} from "./command-process.js";

/** How often running commands are looked at. */
const WATCH_MS = 1_000;
/** Commands one read lists. */
const LISTED = 20;
const WHILE_OFF =
	"It ended while PrismaLens was off; its exit code is unknown.";
const NO_CODE = "It ended without leaving an exit code.";

interface Watched {
	threadId: string;
	dir: string;
}

/**
 * Commands an agent had PrismaLens run outside its turn (#1334 C6). PrismaLens starts each one
 * behind a wrapper that outlives both the turn and PrismaLens, then reads how it ended from
 * the wrapper's file.
 */
@Injectable()
export class ThreadCommandsService
	implements OnApplicationBootstrap, OnModuleDestroy
{
	private readonly logger = new Logger({ context: "ThreadCommands" });
	private readonly watched = new Map<string, Watched>();
	/** Commands being ended now: the watch leaves them alone. */
	private readonly ending = new Map<string, Promise<boolean>>();
	private timer: ReturnType<typeof setInterval> | undefined;
	private looking: Promise<void> | null = null;

	constructor(
		private readonly prisma: PrismaService,
		private readonly harness: HarnessService,
	) {}

	/** What ran on through a restart is watched again; what ended meanwhile is read from its file. */
	async onApplicationBootstrap(): Promise<void> {
		const rows = await this.prisma.threadCommand.findMany({
			where: { state: "running" },
		});
		for (const row of rows) {
			this.watch(row);
			const dir = commandDir(row.investigationId, row.id);
			const running = await isRunning(dir, true).catch(() => true);
			if (!running) await this.ended(row.id, WHILE_OFF);
		}
	}

	async onModuleDestroy(): Promise<void> {
		clock.clearInterval(this.timer);
		this.timer = undefined;
		await this.looking?.catch(() => undefined);
	}

	/** The folder a thread's commands run in, or null when it has none; `start` makes a scratch folder again. */
	async folderOf(threadId: string): Promise<string | null> {
		const row = await this.prisma.investigation.findUnique({
			where: { id: threadId },
			select: { workspace: true },
		});
		const cwd = RunWorkspaceSchema.safeParse(
			safeParseJsonObject(row?.workspace ?? null),
		).data?.cwd;
		if (!cwd) return null;
		if (isScratchOf(threadId, cwd)) return cwd;
		const there = await stat(cwd).catch(() => null);
		return there?.isDirectory() ? cwd : null;
	}

	/** The command `actionId` started, if it did. */
	async startedBy(actionId: string): Promise<CommandView | null> {
		const row = await this.prisma.threadCommand.findUnique({
			where: { actionId },
		});
		return row ? view(row) : null;
	}

	/** Starts a command once per `actionId`. */
	async start(
		threadId: string,
		input: { command: string; reason: string; cwd: string },
		actionId: string,
	): Promise<CommandView> {
		const before = await this.startedBy(actionId);
		if (before) return before;
		const env = await this.envFor(threadId);
		const row = await this.prisma.threadCommand.create({
			data: { investigationId: threadId, actionId, ...input },
		});
		holdWorkspace(threadId, row.id);
		try {
			if (isScratchOf(threadId, input.cwd)) makeScratch(threadId);
			await launchCommand(
				commandDir(threadId, row.id),
				{ command: input.command, cwd: input.cwd },
				env,
			);
		} catch (e) {
			this.logger.warn(`Could not start a command of ${threadId}`, e);
			await this.close(row.id, threadId, {
				state: "failed",
				error: (e as Error).message.slice(0, 500),
			});
			return this.one(row.id);
		}
		this.watch(row);
		return view(row);
	}

	async read(threadId: string, id?: string): Promise<CommandView[]> {
		await this.look();
		const rows = await this.prisma.threadCommand.findMany({
			where: { investigationId: threadId, ...(id ? { id } : {}) },
			orderBy: { startedAt: "desc" },
			take: LISTED,
		});
		return rows.map((r) => view(r, !!id));
	}

	running(threadIds: readonly string[]): Promise<number> {
		return this.prisma.threadCommand.count({
			where: { investigationId: { in: [...threadIds] }, state: "running" },
		});
	}

	/** What runs on a thread now, oldest first, for its person. */
	async listRunning(threadId: string): Promise<RunningCommand[]> {
		await this.look();
		const rows = await this.prisma.threadCommand.findMany({
			where: { investigationId: threadId, state: "running" },
			orderBy: { startedAt: "asc" },
		});
		return rows.map((r) => ({
			id: r.id,
			command: r.command,
			reason: r.reason,
			startedAt: r.startedAt.toISOString(),
		}));
	}

	/** A person's Stop on one command; false when it had ended by itself. */
	async stopForUser(threadId: string, id: string): Promise<boolean> {
		if (await this.stop([threadId], id)) return true;
		const row = await this.prisma.threadCommand.findFirst({
			where: { id, investigationId: threadId },
			select: { state: true },
		});
		if (!row)
			throw new ORPCError("NOT_FOUND", {
				message: "This thread has no such command",
			});
		if (row.state === "running")
			throw new ORPCError("CONFLICT", {
				message: "The command could not be ended and is still running",
			});
		return false;
	}

	/** Ends the threads' running commands, or only `id`; returns how many it stopped. */
	async stop(threadIds: readonly string[], id?: string): Promise<number> {
		const rows = await this.prisma.threadCommand.findMany({
			where: {
				investigationId: { in: [...threadIds] },
				state: "running",
				...(id ? { id } : {}),
			},
		});
		const stopped = await Promise.all(rows.map((r) => this.stopOne(r)));
		return stopped.filter(Boolean).length;
	}

	private stopOne(row: ThreadCommand): Promise<boolean> {
		const now = this.ending.get(row.id);
		if (now) return now;
		const work = this.endNow(row).finally(() => this.ending.delete(row.id));
		this.ending.set(row.id, work);
		return work;
	}

	private async endNow(row: ThreadCommand): Promise<boolean> {
		const dir = commandDir(row.investigationId, row.id);
		const result = await readResult(dir);
		if (result) {
			await this.finished(row.id, row.investigationId, result);
			return false;
		}
		if (!(await killCommand(dir))) {
			this.logger.warn(`Command ${row.id} could not be ended`);
			return false;
		}
		await this.close(row.id, row.investigationId, { state: "stopped" });
		return true;
	}

	private watch(row: Pick<ThreadCommand, "id" | "investigationId">): void {
		const threadId = row.investigationId;
		holdWorkspace(threadId, row.id);
		this.watched.set(row.id, { threadId, dir: commandDir(threadId, row.id) });
		if (this.timer) return;
		this.timer = clock.setInterval(
			() =>
				void this.look().catch((e) =>
					this.logger.warn("Could not look at the running commands", e),
				),
			WATCH_MS,
		);
		this.timer.unref?.();
	}

	/** One pass over what runs; a call during a pass shares it. */
	private look(): Promise<void> {
		this.looking ??= this.lookOnce().finally(() => {
			this.looking = null;
		});
		return this.looking;
	}

	private async lookOnce(): Promise<void> {
		if (!this.watched.size) return;
		const rows = await this.prisma.threadCommand.findMany({
			where: { id: { in: [...this.watched.keys()] } },
			select: { id: true },
		});
		const kept = new Set(rows.map((r) => r.id));
		for (const [id, { threadId, dir }] of [...this.watched]) {
			if (this.ending.has(id)) continue;
			// Its thread is gone, and the command with it.
			if (!kept.has(id)) {
				if (await killCommand(dir)) await this.forget(id, threadId, dir);
			} else if (!(await isRunning(dir))) await this.ended(id, NO_CODE);
			else {
				const result = await readResult(dir);
				if (result) await this.finished(id, threadId, result);
			}
		}
	}

	/** Its process is gone: the file says how it ended, or nobody can. */
	private async ended(id: string, unknown: string): Promise<void> {
		const at = this.watched.get(id);
		if (!at || this.ending.has(id)) return;
		const result = await readResult(at.dir);
		if (result) await this.finished(id, at.threadId, result);
		else
			await this.close(id, at.threadId, { state: "unknown", error: unknown });
	}

	private finished(
		id: string,
		threadId: string,
		r: CommandResult,
	): Promise<void> {
		return this.close(id, threadId, {
			state: r.error ? "failed" : "exited",
			...(r.error ? { error: r.error } : {}),
			exitCode: r.code ?? null,
			signal: r.signal ?? null,
			output: r.output,
			outputBytes: r.bytes,
			endedAt: new Date(r.endedAt),
		});
	}

	private async close(
		id: string,
		threadId: string,
		data: Pick<ThreadCommand, "state"> & Partial<ThreadCommand>,
	): Promise<void> {
		await this.prisma.threadCommand.updateMany({
			where: { id, state: "running" },
			data: { endedAt: clock.date(), ...data },
		});
		await this.forget(id, threadId, commandDir(threadId, id));
	}

	private async forget(
		id: string,
		threadId: string,
		dir: string,
	): Promise<void> {
		this.watched.delete(id);
		releaseWorkspaceHold(threadId, id);
		if (!this.watched.size) {
			clock.clearInterval(this.timer);
			this.timer = undefined;
		}
		try {
			await clearCommandFiles(dir);
		} catch (e) {
			this.logger.warn(`Could not remove a command's files at ${dir}`, e);
		}
	}

	private async one(id: string): Promise<CommandView> {
		return view(
			await this.prisma.threadCommand.findUniqueOrThrow({ where: { id } }),
		);
	}

	/** What the thread's agent inherits: the user's environment, or named variables only when no person started it (#817). */
	private async envFor(threadId: string): Promise<Record<string, string>> {
		const [settings, job] = await Promise.all([
			this.harness.getSettings(),
			this.prisma.job.findUnique({
				where: { investigationId: threadId },
				select: { payload: true },
			}),
		]);
		const data = safeParseJsonObject(job?.payload ?? null);
		const policy = prismalensLaunchPolicy({
			strict: settings.strictEnv === true,
			unattendedGithub: settings.unattendedGithub === true,
			// A job that cannot be read is treated as nobody's, which gets the least.
			startedBy: data
				? startedByOf(data as unknown as InvestigationJobData)
				: "schedule",
		});
		return Object.fromEntries(
			Object.entries(process.env).filter(
				(e): e is [string, string] =>
					e[1] !== undefined && hostNameReaches(policy, e[0]),
			),
		);
	}
}

function view(r: ThreadCommand, whole = false): CommandView {
	return {
		id: r.id,
		command: r.command,
		state: r.state as CommandView["state"],
		startedAt: r.startedAt.toISOString(),
		...(r.endedAt ? { endedAt: r.endedAt.toISOString() } : {}),
		...(r.exitCode !== null ? { exitCode: r.exitCode } : {}),
		...(r.signal ? { signal: r.signal } : {}),
		...(r.error
			? r.state === "unknown"
				? { note: r.error }
				: { error: r.error }
			: {}),
		...(whole && r.output !== null
			? { output: r.output, outputBytes: r.outputBytes ?? 0 }
			: {}),
	};
}
