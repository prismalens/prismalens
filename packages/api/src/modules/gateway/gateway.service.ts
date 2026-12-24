// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { Injectable, Optional } from "@nestjs/common";
import { HttpAdapterHost, ModuleRef } from "@nestjs/core";
import { HARNESS_REGISTRY } from "@prismalens/config/harness";
import {
	AccessLevelSchema,
	type Artifact,
	type AskWhy,
	isWorkflowLive,
	plTool,
	RunUsageSchema,
	type RunWorkspace,
	RunWorkspaceSchema,
} from "@prismalens/contracts/schemas";
import {
	type GatewayCall,
	type GatewayCallCount,
	type GatewayEntry,
	levelVerdict,
} from "@prismalens/engine";
import {
	type AskedCall,
	autoAllowed,
	fail,
	type HarnessScope,
	type HarnessTool,
	harnessMcpServer,
	harnessPromptLine,
	isFailure,
	type LevelGate,
	type RunView,
	runView,
	servedTo,
	type ToolOutcome,
} from "@prismalens/integrations/harness";
import { Logger } from "@prismalens/logger";
import * as clock from "../../core/clock.js";
import { PreviewsService } from "../../core/previews/previews.service.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import { resolveServiceVersion } from "../../shared/utils/service-version.js";
import { attachmentsDir } from "../investigations/attachments.service.js";
import { workspaceBranches } from "../investigations/remote-heads.js";
import { Citations } from "../references/citations.js";
import { setAgentTitle } from "../threads/thread-titles.js";
import { jsonMcpHandler } from "./json-mcp-handler.js";
import { bearerOf, RunTokens } from "./run-tokens.js";
import {
	type AsksData,
	type AttachmentItem,
	BROWSER_HOST,
	BROWSER_TOOLS,
	type BrowserData,
	type CommandsData,
	CRON_JOBS,
	type CronData,
	type GatewayToolData,
	gatewayTools,
	type ProposalsData,
	type RunStatusView,
	THREAD_WATCHES,
	type ThreadAnswers,
	type ThreadTreeData,
	TOOL_ASKS,
	USAGE_READ,
	type UsageData,
	type WatchesData,
} from "./tools/index.js";

/** The route, under the global `api` prefix: one path per run. */
export const GATEWAY_ROUTE = "mcp/runs/:runId";

/** Attachments one listing returns (#848). */
const ATTACHMENTS_LISTED = 100;

/** `raw` as JSON that satisfies `schema`; null when it is absent or not. */
function parseWith<T>(
	schema: {
		safeParse: (v: unknown) => { success: true; data: T } | { success: false };
	},
	raw: string | null | undefined,
): T | null {
	if (!raw) return null;
	try {
		const r = schema.safeParse(JSON.parse(raw));
		return r.success ? r.data : null;
	} catch {
		return null;
	}
}

const logger = new Logger({ context: "Gateway" });

interface RunState {
	turnSignal?: AbortSignal;
	/** False for a run nobody can answer. */
	attended?: boolean;
	/** Every ask waits for a person, at Full access too. */
	waitForAsks?: boolean;
	connected: boolean;
	waiters: Set<(ok: boolean) => void>;
	calls: Map<string, GatewayCallCount>;
	listeners: Set<(c: GatewayCall) => void>;
	/** Every call this lease executed, for the engine's end-of-run read (#848). */
	log: GatewayCall[];
	/** HTML pages the agent published, and who hears the next one (#871). */
	artifacts: Artifact[];
	published: Set<(a: Artifact) => void>;
	/** False once the engine stopped hearing the run: a record would reach neither the stream nor the report. */
	recording: boolean;
	/** What this run lists and may execute (#848). */
	view: RunView;
	/** What the lease gave it, a preview turned off since included; `view` is read from this. */
	leased: readonly HarnessTool[];
	search: boolean;
	/** Set for a follow-up turn, whose wall clock starts anew; the first turn's runs from the row's `startedAt`. */
	turnStartedAt?: Date;
	/** A schedule's turn limit; a person's thread has none (#1334). */
	turnLimitMs?: number;
}

const NO_TOOLS: RunView = { direct: [], deferred: [] };

/** A call the thread's level asks about, held to what the card says. */
export interface AskUserCall {
	runId: string;
	tool: string;
	args: LevelArgs;
	why: AskWhy;
}
export interface LevelArgs {
	input: Record<string, unknown>;
	asked: AskedCall;
}

/** The thread tree as the gateway reaches it; bound by the tree module, which depends on this one. */
export interface TreePort {
	tree: ThreadTreeData;
	proposals: ProposalsData;
	/** Opens the approval card for a call the thread's level asks about, and answers at once. */
	askUser(call: AskUserCall): Promise<ToolOutcome>;
	commands: CommandsData;
	/** "Agents may start threads" is Never: the act tools leave the run's view. */
	actsOff(): Promise<boolean>;
	/** One line on the threads this run started whose state it has not read, or null. */
	statusLine(runId: string): Promise<string | null>;
}

/**
 * The tools that start, message and edit other threads: off with "Agents may start threads: Never".
 * `pl_thread_stop` and `pl_thread_batch` stay: they follow the thread's own permission level.
 */
const TREE_TOOLS = new Set([
	"pl_thread_start",
	"pl_thread_send",
	"pl_thread_rewind",
]);

const NO_TREE = () =>
	fail(
		"disabled",
		"Agent-started threads are not running in this PrismaLens.",
		"Do the work in this thread.",
	);

const NO_COMMANDS = () =>
	fail("disabled", "PrismaLens cannot run a command here.", "Run it yourself.");

/** Pages one run may publish (#871). */
const ARTIFACTS_PER_RUN = 20;
const NOT_LIVE = "This run is not live, so nothing can be recorded on it";

/**
 * PrismaLens's MCP doorway for the agents it launches (#848): its own
 * harness tools only. A run leases a bearer valid on its own path until the run ends.
 */

const LISTEN_WAIT_MS = 60_000;
/** No PR subscriptions outside the full app. */
const NO_SUBSCRIPTIONS = {
	error: "disabled",
	message: "PrismaLens cannot follow a pull request here.",
	next: "Carry on without a subscription.",
} as const;
const NO_ACTIONS = {
	error: "disabled",
	message: "Git actions unavailable.",
	next: "Continue without it.",
} as const;

@Injectable()
export class GatewayService {
	private readonly tokens = new RunTokens();
	private treePort: TreePort | undefined;
	private threadAnswers: ThreadAnswers | undefined;
	private readonly runs = new Map<string, RunState>();
	/** Whether an agent's runs get a core plus `pl_tools_search`: its registry row says (#848). */
	toolSearch = (harness?: string): boolean =>
		!!harness &&
		HARNESS_REGISTRY[harness as keyof typeof HARNESS_REGISTRY]
			?.harnessToolSearch === true;
	/** Every harness tool PrismaLens serves; each run gets a view of them. */
	readonly tools: readonly HarnessTool[];
	private readonly version = resolveServiceVersion();
	private readonly handler = jsonMcpHandler(
		({ authInfo }) => {
			const runId = authInfo?.clientId ?? "";
			return harnessMcpServer({
				runId,
				view: this.runs.get(runId)?.view ?? NO_TOOLS,
				version: this.version,
				onCall: (call) => this.called(runId, call),
				byLevel: this.byLevel,
				// Every thread tool's result carries what changed in the threads this run started.
				note: async (tool) =>
					tool.startsWith("pl_thread_") && this.treePort
						? this.treePort.statusLine(runId)
						: null,
			});
		},
		(e) => logger.warn(`gateway: ${e.message}`),
	);

	constructor(
		private readonly prisma: PrismaService,
		@Optional() private readonly http?: HttpAdapterHost,
		@Optional() private readonly moduleRef?: ModuleRef,
		@Optional() private readonly previews?: PreviewsService,
	) {
		this.tools = gatewayTools(this.data);
	}

	/** The port PrismaLens listens on now; null before that. */
	get port(): number | null {
		const at = this.http?.httpAdapter?.getHttpServer?.()?.address?.();
		return at && typeof at === "object" ? at.port : null;
	}

	/** Whether `token` is the run's own bearer now. */
	holds(runId: string, token: string | null): boolean {
		return this.tokens.verify(runId, token);
	}

	private readonly ended: ((runId: string) => void)[] = [];
	/** `listener` hears of each run whose bearer is taken back. */
	onRevoke(listener: (runId: string) => void): void {
		this.ended.push(listener);
	}

	bindTree(port: TreePort): void {
		this.treePort = port;
	}

	bindThreads(answers: ThreadAnswers): void {
		this.threadAnswers = answers;
	}

	/**
	 * Runs a call to a `rule: "level"` tool, asks the user first, or refuses it, by the level the thread
	 * holds now, the same for every agent. No stored level asks.
	 */
	private readonly byLevel: LevelGate = async (tool, input, ctx) => {
		const row = await this.prisma.investigation.findUnique({
			where: { id: ctx.runId },
			select: { accessLevel: true },
		});
		if (!row)
			return fail(
				"run_ended",
				"This thread is gone.",
				"Stop; nothing more can be done here.",
			);
		const level =
			AccessLevelSchema.safeParse(row.accessLevel).data ?? "supervised";
		if (await tool.unasked?.(input, ctx))
			return tool.run(input, { ...ctx, unasked: true });
		const state = this.runs.get(ctx.runId);
		// Before "nobody is there": Full access has nothing to wait for, unless the run waits for a person.
		if (level === "full-access" && !state?.waitForAsks)
			return tool.run(input, ctx);
		const answer = levelVerdict(
			{
				level,
				reviewer: null,
				unattended: state?.attended === false,
				waitForAsks: state?.waitForAsks,
			},
			{},
		);
		if (answer.verdict === "allow") return tool.run(input, ctx);
		if (answer.verdict === "refuse")
			return fail(
				"disabled",
				`${tool.title} needs the user's approval at this thread's permission level, and nobody is watching this run.`,
				"Leave it undone and say so in your answer.",
			);
		if (!this.treePort)
			return fail(
				"disabled",
				"Approvals cannot open in this PrismaLens, so nothing that needs one can run.",
				"Continue without it.",
			);
		const asked = (await tool.askFirst?.(input, ctx)) ?? {
			title: tool.title,
			detail: JSON.stringify(input),
		};
		if (isFailure(asked)) return asked;
		return this.treePort.askUser({
			runId: ctx.runId,
			tool: tool.name,
			args: { input, asked },
			why: answer.why,
		});
	};

	/** Runs a call the user allowed, held to what they were asked; its turn may have ended since. */
	async runAllowed(
		tool: HarnessTool,
		runId: string,
		{ input, asked }: LevelArgs,
	): Promise<ToolOutcome> {
		const parsed = tool.input.safeParse(input);
		if (!parsed.success)
			return fail(
				"invalid_input",
				`${tool.name} changed since the user was asked.`,
				"Call it again.",
			);
		return tool.run(parsed.data, {
			runId,
			signal: new AbortController().signal,
			approved: asked.pins ?? {},
		});
	}

	/** The run's gateway entry, or null when the api is not listening on a reachable address. */
	async lease(
		runId: string,
		serverName: string,
		harness?: string,
		turnStartedAt?: Date,
		scope: HarnessScope = {},
		turnLimitMs?: number | null,
		repos?: RunWorkspace["repos"],
		turnSignal?: AbortSignal,
	): Promise<GatewayEntry | null> {
		const base = await this.listeningBaseUrl();
		if (!base) return null;
		const tree = await this.treeView(runId);
		// The browser is only for a run someone answers, and only while its switch is on (#1061).
		const browser =
			scope.attended === true && (await this.data.browser.enabled());
		const supportsPr = await this.watches()?.supportsPr?.(runId, repos);
		const leased = await this.withoutOffPreviews(
			servedTo(this.tools, { ...scope, tree: tree.member }).filter(
				(t) =>
					(supportsPr || t.name !== "pl_pr_create") &&
					(!!repos?.length || t.name !== "pl_turn_revert") &&
					(browser || !BROWSER_TOOLS.has(t.name)) &&
					// "Never" also stops messaging between threads, though pl_thread_send is a record tool.
					!(tree.actsOff && TREE_TOOLS.has(t.name)),
			),
		);
		const search = this.toolSearch(harness);
		const token = this.tokens.mint(runId);
		const state: RunState = {
			turnSignal,
			attended: scope.attended,
			waitForAsks: scope.waitForAsks,
			connected: false,
			waiters: new Set(),
			calls: new Map(),
			listeners: new Set(),
			log: [],
			artifacts: [],
			published: new Set(),
			recording: true,
			view: runView(leased, { search }),
			leased,
			search,
			turnStartedAt,
			...(turnLimitMs ? { turnLimitMs } : {}),
		};
		this.runs.set(runId, state);
		const tools = [...state.view.direct, ...state.view.deferred].map(
			(t) => t.name,
		);
		const dottedNames =
			harness &&
			HARNESS_REGISTRY[harness as keyof typeof HARNESS_REGISTRY]
				?.dottedMcpToolNames;
		return {
			url: `${base}/api/mcp/runs/${runId}`,
			token,
			serverName,
			promptLine:
				harnessPromptLine(state.view, serverName) +
				(tools.includes("pl_pr_create")
					? "\nWhen asked to open a pull or merge request, create a local branch if detached, commit the changes and call " +
						(dottedNames
							? `tools.${serverName}.pl_pr_create`
							: "pl_pr_create") +
						" directly with {title, head: branchName, base: targetBranch}. It pushes for you. A never-push origin is intentional."
					: ""),
			tools,
			autoAllow: autoAllowed(state.view),
			connected: () => state.connected,
			onCall: (listener) => {
				state.listeners.add(listener);
				return () => state.listeners.delete(listener);
			},
			calls: () => [...state.calls.values()].map((c) => ({ ...c })),
			closeRecording: () => {
				state.recording = false;
			},
			artifacts: () => [...state.artifacts],
			callLog: () => [...state.log],
			onArtifact: (listener) => {
				state.published.add(listener);
				return () => state.published.delete(listener);
			},
			waitConnected: (ms) =>
				state.connected
					? Promise.resolve(true)
					: new Promise<boolean>((resolve) => {
							const done = (ok: boolean) => {
								clock.clearTimeout(timer);
								state.waiters.delete(done);
								resolve(ok);
							};
							const timer = clock.setTimeout(() => done(false), ms);
							state.waiters.add(done);
						}),
		};
	}

	/** `tools` without those of a preview that is off, or whose switch can't be read. */
	private async withoutOffPreviews(
		tools: readonly HarnessTool[],
	): Promise<readonly HarnessTool[]> {
		const off = new Set<string>();
		for (const id of new Set(tools.map((t) => plTool(t.name)?.preview)))
			if (id && !(await this.previews?.isOn(id))) off.add(id);
		if (!off.size) return tools;
		return tools.filter((t) => !off.has(plTool(t.name)?.preview ?? ""));
	}

	/** Whether the run is linked to another thread, and whether its act tools are off (they then cost no tokens). */
	private async treeView(
		runId: string,
	): Promise<{ member: boolean; actsOff: boolean }> {
		const actsOff = this.treePort ? await this.treePort.actsOff() : true;
		const row = await this.prisma.investigation.findUnique({
			where: { id: runId },
			select: { parentId: true },
		});
		if (!row || row.parentId) return { member: !!row, actsOff };
		const [started, messages] = await Promise.all([
			this.prisma.investigation.count({ where: { parentId: runId } }),
			this.prisma.threadMessage.count({
				where: { OR: [{ fromId: runId }, { toId: runId }] },
			}),
		]);
		return { member: started + messages > 0, actsOff };
	}

	revoke(runId: string): void {
		this.tokens.revoke(runId);
		for (const listener of this.ended) listener(runId);
		const state = this.runs.get(runId);
		this.runs.delete(runId);
		for (const done of state?.waiters ?? []) done(false);
		state?.listeners.clear();
		state?.published.clear();
	}

	private called(runId: string, call: GatewayCall): void {
		const state = this.runs.get(runId);
		if (!state) return;
		const { name, at } = call;
		state.log.push(call);
		const seen = state.calls.get(name);
		state.calls.set(
			name,
			seen
				? { ...seen, count: seen.count + 1 }
				: { name, firstCalledAt: at, count: 1 },
		);
		for (const listener of [...state.listeners]) listener(call);
	}

	async serve(runId: string, request: Request): Promise<Response> {
		const token = bearerOf(request.headers.get("authorization"));
		if (!this.tokens.verify(runId, token)) {
			logger.info(`gateway: refused a request for run ${runId}`);
			return Response.json(
				{ error: "unauthorized" },
				{ status: 401, headers: { "WWW-Authenticate": "Bearer" } },
			);
		}
		const state = this.runs.get(runId);
		if (state && !state.connected) {
			state.connected = true;
			for (const done of state.waiters) done(true);
		}
		// A preview turned off mid-turn leaves the next list, search and call.
		if (state?.leased.some((t) => plTool(t.name)?.preview))
			state.view = runView(await this.withoutOffPreviews(state.leased), {
				search: state.search,
			});
		return this.handler.fetch(request, {
			authInfo: { token: token as string, clientId: runId, scopes: [] },
		});
	}

	/**
	 * Dispatch starts before the server listens, so a run claimed at boot (a queued
	 * job, a resumed one) waits for the address instead of running without tools.
	 */
	private async listeningBaseUrl(
		waitMs = LISTEN_WAIT_MS,
	): Promise<string | null> {
		const now = this.baseUrl();
		if (now) return now;
		const server = this.http?.httpAdapter?.getHttpServer?.() as
			| {
					once?: (e: string, f: () => void) => void;
					off?: (e: string, f: () => void) => void;
			  }
			| undefined;
		if (!server?.once) return null;
		await new Promise<void>((resolve) => {
			const done = () => {
				clock.clearTimeout(timer);
				server.off?.("listening", done);
				resolve();
			};
			const timer = clock.setTimeout(done, waitMs);
			timer.unref?.();
			server.once?.("listening", done);
		});
		return this.baseUrl();
	}

	private baseUrl(): string | null {
		const server = this.http?.httpAdapter?.getHttpServer?.();
		const address = server?.address?.() as AddressInfo | string | null;
		if (!address || typeof address === "string") return null;
		const protocol = "setSecureContext" in server ? "https" : "http";
		const wildcard = ["0.0.0.0", "::"].includes(address.address);
		const host = wildcard
			? "127.0.0.1"
			: address.family === "IPv6"
				? `[${address.address}]`
				: address.address;
		return `${protocol}://${host}:${address.port}`;
	}

	/** ToolAsksService, looked up at call time; absent outside the full app. */
	private toolAsks(): AsksData | null {
		try {
			return (
				this.moduleRef?.get<AsksData>(TOOL_ASKS, { strict: false }) ?? null
			);
		} catch {
			return null;
		}
	}

	/** CronService, looked up at call time; absent outside the full app. */
	private cron(): CronData | null {
		try {
			return (
				this.moduleRef?.get<CronData>(CRON_JOBS, { strict: false }) ?? null
			);
		} catch {
			return null;
		}
	}

	/** UsageService, looked up at call time; absent outside the full app. */
	private usage(): UsageData | null {
		try {
			return (
				this.moduleRef?.get<UsageData>(USAGE_READ, { strict: false }) ?? null
			);
		} catch {
			return null;
		}
	}

	/** BrowserHostService, looked up at call time; absent outside the full app. */
	private browser(): BrowserData | null {
		try {
			return (
				this.moduleRef?.get<BrowserData>(BROWSER_HOST, { strict: false }) ??
				null
			);
		} catch {
			return null;
		}
	}

	/** ThreadWatchesService, looked up at call time; absent outside the full app. */
	private watches(): WatchesData | null {
		try {
			return (
				this.moduleRef?.get<WatchesData>(THREAD_WATCHES, { strict: false }) ??
				null
			);
		} catch {
			return null;
		}
	}

	readonly data: GatewayToolData = {
		browser: {
			enabled: async () => (await this.browser()?.enabled()) ?? false,
			call: async (runId, call, signal) =>
				(await this.browser()?.call(runId, call, signal)) ?? {
					failure: {
						error: "disabled",
						message: "PrismaLens has no browser here.",
						next: "Use your own browser tools.",
					},
				},
		},
		cron: {
			create: async (runId, input) =>
				(await this.cron()?.create(runId, input)) ?? {
					error: "PrismaLens cannot schedule a prompt here.",
					code: "disabled",
					next: "Finish without a cron job.",
				},
			list: async (runId) => (await this.cron()?.list(runId)) ?? [],
			remove: async (runId, jobId) =>
				(await this.cron()?.remove(runId, jobId)) ?? false,
		},
		usage: {
			limits: async () => (await this.usage()?.limits()) ?? { agents: [] },
			summary: async (query) => {
				const usage = this.usage();
				if (!usage) throw new Error("Usage is not recorded here.");
				return usage.summary(query);
			},
		},
		watches: {
			queueRevert: async (id, turn) =>
				(await import("../investigations/turn-revert.js")).queueRevert(
					id,
					turn,
				),
			toOpen: async (id, input) =>
				(await this.watches()?.toOpen?.(id, input)) ?? NO_ACTIONS,
			toFinish: async (id, prId) =>
				(await this.watches()?.toFinish?.(id, prId)) ?? NO_ACTIONS,
			toUndo: async (id, turn) =>
				(await this.watches()?.toUndo?.(id, turn)) ?? NO_ACTIONS,
			undoTurn: async (id, turn) =>
				(await this.watches()?.undoTurn?.(id, turn)) ?? NO_ACTIONS,
			createPr: async (id, input, signal, approved) =>
				(await this.watches()?.createPr?.(
					id,
					input,
					AbortSignal.any([signal, this.runs.get(id)?.turnSignal ?? signal]),
					...(approved ? [approved] : []),
				)) ?? {
					error: true,
					message: "Git actions unavailable.",
				},
			wakeup: async (runId, delay, reason) =>
				(await this.watches()?.wakeup(runId, delay, reason)) ?? {
					error: "PrismaLens cannot schedule a wake here.",
				},
			updatePr: async (runId, change) =>
				(await this.watches()?.updatePr?.(runId, change)) ?? NO_SUBSCRIPTIONS,
			finish: async (runId, input) =>
				(await this.watches()?.finish?.(runId, input)) ?? NO_SUBSCRIPTIONS,
			link: async (runId, url) =>
				(await this.watches()?.link(runId, url)) ?? {
					error: "PrismaLens cannot link a pull request here.",
				},
			subscribe: async (runId, input) =>
				(await this.watches()?.subscribe(runId, input)) ?? NO_SUBSCRIPTIONS,
			unsubscribe: async (runId, input) =>
				(await this.watches()?.unsubscribe(runId, input)) ?? NO_SUBSCRIPTIONS,
			subscriptions: async (runId) =>
				(await this.watches()?.subscriptions(runId)) ?? NO_SUBSCRIPTIONS,
		},
		asks: {
			question: async (runId, questions) =>
				(await this.toolAsks()?.question(runId, questions)) ?? {
					error: "PrismaLens cannot ask the user here.",
				},
			secret: async (runId, input) =>
				(await this.toolAsks()?.secret(runId, input)) ?? {
					error: "PrismaLens cannot ask the user here.",
				},
		},
		threads: {
			answers: () => this.threadAnswers,
			title: (runId, title) => setAgentTitle(this.prisma, runId, title),
		},
		citations: {
			turn: (runId, threadId, key) =>
				new Citations(this.prisma).turn(runId, threadId, key),
		},
		runStatus: (runId) => this.runStatus(runId),
		attachments: {
			list: (runId) => this.attachmentsOf(runId),
			read: (runId, id) => this.attachmentOf(runId, id),
		},
		tree: {
			start: async (runId, input) =>
				this.treePort ? this.treePort.tree.start(runId, input) : NO_TREE(),
			send: async (runId, input) =>
				this.treePort ? this.treePort.tree.send(runId, input) : NO_TREE(),
			rewind: async (runId, input) =>
				this.treePort ? this.treePort.tree.rewind(runId, input) : NO_TREE(),
			batch: async (runId, input) =>
				this.treePort ? this.treePort.tree.batch(runId, input) : NO_TREE(),
		},
		commands: {
			start: async (runId, input) =>
				this.treePort
					? this.treePort.commands.start(runId, input)
					: NO_COMMANDS(),
			read: async (runId, id) =>
				this.treePort ? this.treePort.commands.read(runId, id) : NO_COMMANDS(),
			stop: async (runId, id) =>
				this.treePort ? this.treePort.commands.stop(runId, id) : NO_COMMANDS(),
		},
		proposals: {
			propose: async (runId, change, why) =>
				this.treePort
					? this.treePort.proposals.propose(runId, change, why)
					: { error: "Proposals are not running in this PrismaLens." },
		},
		artifacts: {
			publish: async (runId, page) => {
				const state = this.runs.get(runId);
				if (!state?.recording) return { error: NOT_LIVE, ended: true };
				if (state.artifacts.length >= ARTIFACTS_PER_RUN)
					return {
						error: `This run already holds ${ARTIFACTS_PER_RUN} pages`,
					};
				const artifact: Artifact = {
					id: `a${state.artifacts.length + 1}`,
					...page,
					at: clock.date().toISOString(),
				};
				state.artifacts.push(artifact);
				for (const listener of [...state.published]) listener(artifact);
				return { id: artifact.id };
			},
		},
	};

	private attachmentOwner(runId: string) {
		return this.prisma.investigation.findUnique({
			where: { id: runId },
			select: { id: true },
		});
	}

	private async attachmentsOf(
		runId: string,
	): Promise<{ attachments: AttachmentItem[] } | null> {
		if (!(await this.attachmentOwner(runId))) return null;
		const rows = await this.prisma.attachment.findMany({
			where: { investigationId: runId },
			orderBy: { createdAt: "desc" },
			take: ATTACHMENTS_LISTED,
			select: {
				id: true,
				name: true,
				mimeType: true,
				size: true,
				createdAt: true,
			},
		});
		return {
			attachments: rows.map((r) => ({
				id: r.id,
				name: r.name,
				mimeType: r.mimeType,
				size: r.size,
				at: r.createdAt.toISOString(),
			})),
		};
	}

	private async attachmentOf(runId: string, id: string) {
		if (!(await this.attachmentOwner(runId))) return null;
		const row = await this.prisma.attachment.findFirst({
			where: { id, investigationId: runId },
			select: { id: true, name: true, mimeType: true, size: true },
		});
		if (!row) return null;
		return {
			name: row.name,
			mimeType: row.mimeType,
			size: row.size,
			// The bytes sit under the attachments directory by row id, as AttachmentsService writes them.
			text: () =>
				readFile(join(attachmentsDir(), row.id), "utf8").catch(() => null),
			bytes: () => readFile(join(attachmentsDir(), row.id)).catch(() => null),
		};
	}

	private async runStatus(runId: string): Promise<RunStatusView | null> {
		const row = await this.prisma.investigation.findUnique({
			where: { id: runId },
			select: {
				status: true,
				startedAt: true,
				usage: true,
				accessLevel: true,
				workspace: true,
			},
		});
		if (!row) return null;
		const usage = parseWith(RunUsageSchema, row.usage);
		const ws = parseWith(RunWorkspaceSchema, row.workspace);
		const branches = await workspaceBranches(ws);
		const live = this.runs.get(runId);
		const clockStart = live?.turnStartedAt ?? row.startedAt;
		const limitMs = live?.turnLimitMs;
		return {
			status: row.status,
			usage: usage
				? {
						used: usage.used,
						size: usage.size,
						...(usage.cost ? { cost: usage.cost } : {}),
					}
				: null,
			// The clock runs from the status turning running, or from a follow-up's own start; a person's thread has none.
			secondsLeft:
				clockStart && limitMs
					? Math.max(
							0,
							Math.round((clockStart.getTime() + limitMs - clock.now()) / 1000),
						)
					: null,
			accessLevel: row.accessLevel,
			repos: (ws?.repos ?? []).map((r, i) => ({
				name: r.name,
				subPath: r.subPath,
				branch: branches[i] ?? null,
				commit: r.head,
			})),
		};
	}
}
