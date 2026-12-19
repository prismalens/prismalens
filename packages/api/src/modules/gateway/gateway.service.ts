// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readFile, realpath, stat } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { isAbsolute, join, relative, resolve } from "node:path";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { Injectable, Optional } from "@nestjs/common";
import { HttpAdapterHost, ModuleRef } from "@nestjs/core";
import { HARNESS_REGISTRY } from "@prismalens/config/harness";
import {
	type Artifact,
	FixVerdictSchema,
	InvestigationReportSchema,
	isWorkflowLive,
	type QuoteAnchor,
	type RecordedFinding,
	RunUsageSchema,
	type RunWorkspace,
	RunWorkspaceSchema,
} from "@prismalens/contracts/schemas";
import type { Prisma } from "@prismalens/database";
import {
	type Findings,
	FindingsLedger,
	type GatewayCall,
	type GatewayCallCount,
	type GatewayEntry,
	quoteLine,
} from "@prismalens/engine";
import {
	autoAllowed,
	fail,
	type HarnessScope,
	type HarnessTool,
	harnessMcpServer,
	harnessPromptLine,
	type RunView,
	runView,
	servedTo,
} from "@prismalens/integrations/harness";
import { Logger } from "@prismalens/logger";
import * as clock from "../../core/clock.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import { safeParseJsonObject } from "../../shared/utils/json-utils.js";
import { hasWildcard } from "../../shared/utils/literal-like.js";
import { resolveServiceVersion } from "../../shared/utils/service-version.js";
import { attachmentsDir } from "../investigations/attachments.service.js";
import { Citations } from "../references/citations.js";
import { threadLink } from "../thread-tree/tree-text.js";
import { SIDE_QUESTION } from "../threads/side-question.js";
import { setAgentTitle } from "../threads/thread-titles.js";
import { bearerOf, RunTokens } from "./run-tokens.js";
import {
	listRunbooks,
	type RunbookEntry,
	type RunbookRepo,
	readRunbook,
} from "./runbooks.js";
import {
	type AsksData,
	type AttachmentItem,
	BROWSER_HOST,
	BROWSER_TOOLS,
	type BrowserData,
	type ChangeItem,
	CRON_JOBS,
	type CronData,
	type GatewayToolData,
	gatewayTools,
	type IncidentView,
	type InvestigationsQuery,
	type PastFix,
	type PastInvestigation,
	type ProposalsData,
	type RunStatusView,
	type ServiceView,
	type SimilarIncident,
	THREAD_WATCHES,
	type ThreadSummary,
	type ThreadTreeData,
	type ThreadView,
	type TimelineItem,
	TOOL_ASKS,
	USAGE_READ,
	type UsageData,
	type WatchesData,
} from "./tools/index.js";

/** The route, under the global `api` prefix: one path per run. */
export const GATEWAY_ROUTE = "mcp/runs/:runId";

const RUNBOOKS_SETTING = "sources.runbooks.enabled";
/** How far before the incident `pl_incident_get` reads change events, and how many (#848). */
const CHANGES_BEFORE_MS = 24 * 3_600_000;
const CHANGES_TAKE = 20;
/** What the pre-run index reads: the first repos, one at a time, and the first entries (#848). */
const INDEX_REPOS = 5;
const INDEX_ENTRIES = 50;
/** What `pl_thread_read` returns of an unfinished thread, and the rows it looks through for it (#848). */
const THREAD_STEPS = 20;
const THREAD_STEP_ROWS = 60;
const STEP_CHARS = 1_000;
const TIMELINE_TEXT_CHARS = 500;
const SERVICE_LINKS = 50;
/** Attachments one listing returns, and the fix-check entries one pl_fixes_list reads (#848). */
const ATTACHMENTS_LISTED = 100;
const FIX_CHECK_ROWS = 500;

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

/** The environment and version a change event's metadata names. */
function changeFacts(metadata: string | null): {
	environment: string | null;
	version: string | null;
} {
	const meta = safeParseJsonObject(metadata) ?? {};
	const env = meta.environment ?? meta.env;
	return {
		environment: typeof env === "string" ? env : null,
		version: typeof meta.version === "string" ? meta.version : null,
	};
}

/** A run's records: its incident, else its project, and the services in play (#1020). */
interface RecordScope {
	incident: {
		id: string;
		number: number;
		triggeredAt: Date;
		serviceId: string | null;
	} | null;
	repositoryId: string | null;
	serviceIds: string[];
}

/** The runs a project or service thread may read: the project's, its services' and their incidents'. */
const SUMMARY_SELECT = {
	id: true,
	title: true,
	kind: true,
	status: true,
	incidentId: true,
	scheduleId: true,
	startedAt: true,
	completedAt: true,
	harness: true,
	model: true,
	summary: true,
} as const;

/** A thread as pl_thread_list shows it, with the link to message it by. */
function summaryOf(r: {
	id: string;
	title: string | null;
	kind: string;
	status: string;
	incidentId: string | null;
	scheduleId: string | null;
	startedAt: Date | null;
	completedAt: Date | null;
	harness: string | null;
	model: string | null;
	summary: string | null;
}): ThreadSummary {
	return {
		id: r.id,
		title: r.title,
		link: threadLink(r),
		kind: r.kind,
		status: r.status,
		startedAt: r.startedAt?.toISOString() ?? null,
		finishedAt: r.completedAt?.toISOString() ?? null,
		agent: r.harness,
		model: r.model,
		...(r.status === "completed" && r.summary ? { summary: r.summary } : {}),
	};
}

function ownedBy(scope: RecordScope): Record<string, unknown>[] {
	const ids = scope.serviceIds;
	return [
		...(scope.repositoryId ? [{ repositoryId: scope.repositoryId }] : []),
		...(ids.length
			? [{ serviceId: { in: ids } }, { incident: { serviceId: { in: ids } } }]
			: []),
	];
}

function inScope(
	scope: RecordScope,
	row: {
		repositoryId: string | null;
		serviceId: string | null;
		incident: { serviceId: string | null } | null;
	},
): boolean {
	const ids = scope.serviceIds;
	return (
		(!!scope.repositoryId && row.repositoryId === scope.repositoryId) ||
		(!!row.serviceId && ids.includes(row.serviceId)) ||
		(!!row.incident?.serviceId && ids.includes(row.incident.serviceId))
	);
}

/** An incident's files, or a thread's own when it has no incident. */
const filesOf = (runId: string, incident: { id: string } | null) =>
	incident ? { incidentId: incident.id } : { investigationId: runId };

export interface RunbookIndex {
	entries: RunbookEntry[];
	/** Why the scan did not run, when it did not. */
	skipped?: string;
}

const logger = new Logger({ context: "Gateway" });

/** The MCP SDK's own notice for the response mode chosen here (#1024 surface F). */
const SDK_MODE_NOTICE = /^responseMode: 'json' drops mid-call notifications/;

/**
 * Runs `make` with the MCP SDK's startup notice about JSON responses sent to debug:
 * the SDK prints it unconditionally for the mode this gateway picks on purpose.
 */
export function quietly<T>(make: () => T): T {
	const warn = console.warn;
	console.warn = (...args: unknown[]) => {
		if (typeof args[0] === "string" && SDK_MODE_NOTICE.test(args[0]))
			logger.debug(args[0]);
		else warn(...args);
	};
	try {
		return make();
	} finally {
		console.warn = warn;
	}
}

interface RunState {
	turnSignal?: AbortSignal;
	connected: boolean;
	waiters: Set<(ok: boolean) => void>;
	calls: Map<string, GatewayCallCount>;
	listeners: Set<(c: GatewayCall) => void>;
	/** Every call this lease executed, for the engine's end-of-run read (#848). */
	log: GatewayCall[];
	ledger: FindingsLedger;
	found: Set<(f: RecordedFinding) => void>;
	/** The read of what earlier turns recorded, kept until it succeeds (#930 OBJ-006). */
	history?: () => Promise<Findings>;
	loading?: Promise<void>;
	/** HTML pages the agent published, and who hears the next one (#871). */
	artifacts: Artifact[];
	published: Set<(a: Artifact) => void>;
	/** False once the engine stopped hearing the run: a record would reach neither the stream nor the report. */
	recording: boolean;
	/** What this run lists and may execute (#848). */
	view: RunView;
	/** Set for a follow-up turn, whose wall clock starts anew; the first turn's runs from the row's `startedAt`. */
	turnStartedAt?: Date;
	/** An alert's or a schedule's turn limit; a person's thread has none (#1334). */
	turnLimitMs?: number;
}

const NO_TOOLS: RunView = { direct: [], deferred: [] };

/** The thread tree as the gateway reaches it; bound by the tree module, which depends on this one. */
export interface TreePort {
	tree: ThreadTreeData;
	proposals: ProposalsData;
	/** "Agents may start threads" is Never: the act tools leave the run's view. */
	actsOff(): Promise<boolean>;
	/** One line on the threads this run started whose state it has not read, or null. */
	statusLine(runId: string): Promise<string | null>;
}

/** The tools that start, message and stop other threads: off with "Agents may start threads: Never". */
const TREE_TOOLS = new Set([
	"pl_thread_start",
	"pl_thread_send",
	"pl_thread_cancel",
	"pl_thread_rewind",
]);

const NO_TREE = () =>
	fail(
		"disabled",
		"Agent-started threads are not running in this PrismaLens.",
		"Do the work in this thread.",
	);

/** The largest file a recorded quote is looked up in. */
const QUOTE_FILE_BYTES = 2_000_000;
/** Pages one run may publish (#871). */
const ARTIFACTS_PER_RUN = 20;
const NOT_LIVE = "This run is not live, so nothing can be recorded on it";
const NO_HISTORY =
	"PrismaLens could not read what this run recorded earlier, so nothing was recorded; retry this call";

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

@Injectable()
export class GatewayService {
	private readonly tokens = new RunTokens();
	private treePort: TreePort | undefined;
	private readonly runs = new Map<string, RunState>();
	/** Whether an agent's runs get a core plus `pl_tools_search`: its registry row says (#848). */
	toolSearch = (harness?: string): boolean =>
		!!harness &&
		HARNESS_REGISTRY[harness as keyof typeof HARNESS_REGISTRY]
			?.harnessToolSearch === true;
	/** Every harness tool PrismaLens serves; each run gets a view of them. */
	readonly tools: readonly HarnessTool[];
	private readonly version = resolveServiceVersion();
	private readonly handler = quietly(() =>
		createMcpHandler(
			({ authInfo }) => {
				const runId = authInfo?.clientId ?? "";
				return harnessMcpServer({
					runId,
					view: this.runs.get(runId)?.view ?? NO_TOOLS,
					version: this.version,
					onCall: (call) => this.called(runId, call),
					// Every thread tool's result carries what changed in the threads this run started.
					note: async (tool) =>
						tool.startsWith("pl_thread_") && this.treePort
							? this.treePort.statusLine(runId)
							: null,
				});
			},
			{
				responseMode: "json",
				onerror: (e) => logger.warn(`gateway: ${e.message}`),
			},
		),
	);

	constructor(
		private readonly prisma: PrismaService,
		@Optional() private readonly http?: HttpAdapterHost,
		@Optional() private readonly moduleRef?: ModuleRef,
	) {
		this.tools = gatewayTools(this.data);
	}

	bindTree(port: TreePort): void {
		this.treePort = port;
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
		const token = this.tokens.mint(runId);
		const state: RunState = {
			turnSignal,
			connected: false,
			waiters: new Set(),
			calls: new Map(),
			listeners: new Set(),
			log: [],
			ledger: new FindingsLedger(),
			found: new Set(),
			artifacts: [],
			published: new Set(),
			recording: true,
			view: runView(
				servedTo(this.tools, { ...scope, tree: tree.member }).filter(
					(t) =>
						(supportsPr || t.name !== "pl_pr_create") &&
						(!!repos?.length || t.name !== "pl_turn_revert") &&
						(browser || !BROWSER_TOOLS.has(t.name)) &&
						// "Never" also stops messaging between threads, though pl_thread_send is a record tool.
						!(tree.actsOff && TREE_TOOLS.has(t.name)),
				),
				{ search: this.toolSearch(harness) },
			),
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
							? "tools." + serverName + ".pl_pr_create"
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
			sawOutput: (toolCallId, text) => {
				for (const e of state.ledger.sawOutput(toolCallId, text))
					this.recorded(state, { type: "evidence", ...e });
			},
			restore: async (load) => {
				state.history = load;
				await this.loadHistory(state);
			},
			onFinding: (listener) => {
				state.found.add(listener);
				return () => state.found.delete(listener);
			},
			findings: () => state.ledger.snapshot(),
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
		const state = this.runs.get(runId);
		this.runs.delete(runId);
		for (const done of state?.waiters ?? []) done(false);
		state?.listeners.clear();
		state?.found.clear();
		state?.published.clear();
	}

	/** False while earlier records are unread: numbering on an empty ledger would reissue their ids. */
	private async loadHistory(state: RunState): Promise<boolean> {
		const load = state.history;
		if (!load) return true;
		state.loading ??= load()
			.then((found) => {
				state.ledger.restore(found);
				state.history = undefined;
			})
			.finally(() => {
				state.loading = undefined;
			});
		return state.loading.then(
			() => true,
			(e) => {
				logger.warn(
					`gateway: could not read the run's recorded findings: ${e}`,
				);
				return false;
			},
		);
	}

	private recorded(state: RunState, finding: RecordedFinding): void {
		for (const listener of [...state.found]) listener(finding);
	}

	/** The line of the workspace file at `path` holding the quote; null when it is not there or outside the run's workspace. */
	private async fileAnchor(
		runId: string,
		path: string,
		quote: string,
	): Promise<QuoteAnchor | null> {
		const ws = await this.workspaceOf(runId);
		if (!ws) return null;
		const file = isAbsolute(path) ? path : resolve(ws.cwd, path);
		try {
			const real = await realpath(file);
			const roots = await Promise.all(
				[ws.cwd, ...ws.repos.map((r) => r.dir)].map((d) =>
					realpath(d).catch(() => null),
				),
			);
			// A path the agent names is read only inside the run's own copy, never elsewhere on disk.
			const inside = roots.some((root) => {
				if (!root) return false;
				const rel = relative(root, real);
				return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
			});
			if (!inside) return null;
			const info = await stat(real);
			if (!info.isFile() || info.size > QUOTE_FILE_BYTES) return null;
			const line = quoteLine(await readFile(real, "utf8"), quote);
			return line ? { in: "file", path: file, line } : null;
		} catch {
			return null;
		}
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
			createPr: async (id, input, signal) =>
				(await this.watches()?.createPr?.(
					id,
					input,
					AbortSignal.any([signal, this.runs.get(id)?.turnSignal ?? signal]),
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
		runbooks: {
			list: async (runId, service) =>
				(await this.runbooksEnabled())
					? listRunbooks(await this.runbookRepos(runId), { service })
					: [],
			read: async (runId, path, service) =>
				(await this.runbooksEnabled())
					? readRunbook(await this.runbookRepos(runId), path, service)
					: {
							ok: false,
							error: "Runbook discovery is turned off in PrismaLens.",
							disabled: true,
						},
		},
		searchInvestigations: (q) => this.searchInvestigations(q),
		incident: (q) => this.incident(q),
		threads: {
			list: (q) => this.listThreads(q),
			read: (runId, threadId, page) => this.readThread(runId, threadId, page),
			title: (runId, title) => setAgentTitle(this.prisma, runId, title),
		},
		citations: {
			turn: (runId, threadId, key) =>
				new Citations(this.prisma).turn(runId, threadId, key),
		},
		incidentRecord: {
			timeline: (runId, limit) => this.timeline(runId, limit),
			scope: (runId) => this.changeScope(runId),
			changes: (q) => this.changesIn(q),
		},
		service: (name) => this.serviceView(name),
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
			cancel: async (runId, id, reason, requestId) =>
				this.treePort
					? this.treePort.tree.cancel(runId, id, reason, requestId)
					: NO_TREE(),
			rewind: async (runId, input) =>
				this.treePort ? this.treePort.tree.rewind(runId, input) : NO_TREE(),
		},
		proposals: {
			propose: async (runId, change, why) =>
				this.treePort
					? this.treePort.proposals.propose(runId, change, why)
					: { error: "Proposals are not running in this PrismaLens." },
		},
		history: {
			similar: (runId, limit) => this.similarTo(runId, limit),
			fixes: (runId, limit) => this.pastFixes(runId, limit),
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
		findings: {
			recordEvidence: async (runId, input) => {
				const state = this.runs.get(runId);
				if (!state?.recording) return { error: NOT_LIVE };
				if (!(await this.loadHistory(state))) return { error: NO_HISTORY };
				const file = input.path
					? await this.fileAnchor(runId, input.path, input.quote)
					: null;
				// The run can end while the file is read; nothing is kept for an ended run.
				if (this.runs.get(runId) !== state || !state.recording)
					return { error: NOT_LIVE };
				const r = state.ledger.addEvidence(
					input,
					file,
					clock.date().toISOString(),
				);
				if (!("error" in r)) this.recorded(state, { type: "evidence", ...r });
				return r;
			},
			recordHypothesis: async (runId, input) => {
				const state = this.runs.get(runId);
				if (!state?.recording) return { error: NOT_LIVE };
				if (!(await this.loadHistory(state))) return { error: NO_HISTORY };
				if (this.runs.get(runId) !== state || !state.recording)
					return { error: NOT_LIVE };
				const r = state.ledger.addHypothesis(input, clock.date().toISOString());
				if (!("error" in r)) this.recorded(state, { type: "hypothesis", ...r });
				return r;
			},
		},
	};

	/** The pre-run index of the run's runbooks: titles and paths only, never their text. */
	async runbookIndex(
		runId: string,
		signal?: AbortSignal,
	): Promise<RunbookIndex> {
		signal?.throwIfAborted();
		if (!(await this.runbooksEnabled()))
			return { entries: [], skipped: "runbook discovery is turned off" };
		signal?.throwIfAborted();
		const repos = (await this.runbookRepos(runId)).slice(0, INDEX_REPOS);
		return {
			entries: await listRunbooks(repos, {
				limit: INDEX_ENTRIES,
				...(signal ? { signal } : {}),
			}),
		};
	}

	/** On unless the operator switched it off. */
	async runbooksEnabled(): Promise<boolean> {
		const row = await this.prisma.setting.findUnique({
			where: { key: RUNBOOKS_SETTING },
			select: { value: true },
		});
		return row?.value !== "false";
	}

	/** The repos the run recorded, each at the commit it saw. */
	private async runbookRepos(runId: string): Promise<RunbookRepo[]> {
		const ws = await this.workspaceOf(runId);
		const project = !!(await this.scopeOf(runId))?.repositoryId;
		return (ws?.repos ?? []).flatMap((r) => {
			// A project thread's repos name no service (#1020): its runbooks go by the repo's name.
			const services = r.services.length ? r.services : project ? [r.name] : [];
			return services.length
				? [
						{
							name: r.name,
							dir: r.dir,
							head: r.head,
							subPath: r.subPath,
							services,
						},
					]
				: [];
		});
	}

	private async workspaceOf(runId: string): Promise<RunWorkspace | null> {
		const row = await this.prisma.investigation.findUnique({
			where: { id: runId },
			select: { workspace: true },
		});
		return parseWith(RunWorkspaceSchema, row?.workspace);
	}

	/** The run's incident; null when the run has none. */
	private async runIncident(runId: string) {
		const row = await this.prisma.investigation.findUnique({
			where: { id: runId },
			select: {
				incident: {
					select: {
						id: true,
						number: true,
						triggeredAt: true,
						serviceId: true,
					},
				},
			},
		});
		return row?.incident ?? null;
	}

	/** The incident's own service and every alert's, not just the alerts shown (#848). */
	private async serviceIdsOf(
		incidentId: string,
		serviceId: string | null,
	): Promise<string[]> {
		const alertServices = await this.prisma.alert.findMany({
			where: { incidentId, serviceId: { not: null } },
			select: { serviceId: true },
			distinct: ["serviceId"],
		});
		return [
			...new Set(
				[serviceId, ...alertServices.map((a) => a.serviceId)].filter(
					(id): id is string => !!id,
				),
			),
		];
	}

	/**
	 * What a run's records are about (#1020): its incident, else its project or service and
	 * the services in play. Null for a run with nothing to read (no row, or no subject).
	 */
	private async scopeOf(runId: string): Promise<RecordScope | null> {
		const row = await this.prisma.investigation.findUnique({
			where: { id: runId },
			select: {
				serviceId: true,
				repositoryId: true,
				incident: {
					select: {
						id: true,
						number: true,
						triggeredAt: true,
						serviceId: true,
					},
				},
			},
		});
		if (!row) return null;
		if (row.incident)
			return {
				incident: row.incident,
				repositoryId: null,
				serviceIds: await this.serviceIdsOf(
					row.incident.id,
					row.incident.serviceId,
				),
			};
		if (row.serviceId)
			return {
				incident: null,
				repositoryId: null,
				serviceIds: [row.serviceId],
			};
		if (!row.repositoryId) return null;
		const linked = await this.prisma.serviceRepository.findMany({
			where: { repositoryId: row.repositoryId },
			select: { serviceId: true },
		});
		return {
			incident: null,
			repositoryId: row.repositoryId,
			serviceIds: [...new Set(linked.map((l) => l.serviceId))],
		};
	}

	private async listThreads(q: {
		query?: string;
		runId: string;
		service?: string;
		startedBy?: "me" | "starter";
		limit: number;
	}): Promise<
		{ threads: ThreadSummary[]; incomplete?: boolean } | { error: string }
	> {
		if (q.startedBy)
			return this.startLinks(q.runId, q.startedBy, q.limit, q.query);
		const scope = await this.scopeOf(q.runId);
		if (!scope)
			return { error: "This thread has no records to list threads from." };
		const { incident } = scope;
		let where: Record<string, unknown> = incident
			? { id: { not: q.runId }, incidentId: incident.id }
			: { id: { not: q.runId }, OR: ownedBy(scope) };
		if (q.service) {
			const service = await this.prisma.service.findUnique({
				where: { name: q.service },
				select: { id: true },
			});
			if (!service)
				return { error: `PrismaLens has no service named "${q.service}".` };
			// The scope pl_thread_read enforces, so every id listed can be read.
			if (!scope.serviceIds.includes(service.id))
				return { error: `"${q.service}" is not a service of this thread.` };
			where = incident
				? { id: { not: q.runId }, incident: { serviceId: service.id } }
				: {
						id: { not: q.runId },
						OR: [
							{ serviceId: service.id },
							{ incident: { serviceId: service.id } },
						],
					};
		}
		return this.threadSummaries(where, q.limit, q.query);
	}

	private async threadSummaries(
		scope: Record<string, unknown>,
		limit: number,
		query?: string,
	): Promise<{ threads: ThreadSummary[]; incomplete?: boolean }> {
		const where = query ? { ...scope, title: { contains: query } } : scope;
		// SQLite LIKE treats _ and % as wildcards. Filter scoped candidates before counting matches.
		const literal = query && hasWildcard(query) ? query.toLowerCase() : null;
		const scanLimit = 500;
		const rows = await this.prisma.investigation.findMany({
			where,
			orderBy: { createdAt: "desc" },
			take: literal ? scanLimit + 1 : limit,
			select: SUMMARY_SELECT,
		});
		if (!literal) return { threads: rows.map(summaryOf) };
		const threads = rows
			.slice(0, scanLimit)
			.filter((row) => row.title?.toLowerCase().includes(literal))
			.slice(0, limit)
			.map(summaryOf);
		return {
			threads,
			...(rows.length > scanLimit && threads.length < limit
				? { incomplete: true }
				: {}),
		};
	}

	/** The threads `runId` started, or the one that started it, whatever their subject. */
	private async startLinks(
		runId: string,
		startedBy: "me" | "starter",
		limit: number,
		query?: string,
	): Promise<{ threads: ThreadSummary[]; incomplete?: boolean }> {
		const self = await this.prisma.investigation.findUnique({
			where: { id: runId },
			select: { parentId: true },
		});
		const where =
			startedBy === "me"
				? {
						parentId: runId,
						OR: [{ role: null }, { role: { notIn: ["fork", SIDE_QUESTION] } }],
					}
				: { id: self?.parentId ?? "" };
		return this.threadSummaries(where, limit, query);
	}

	/**
	 * One started the other, or a message passed between them (#1101 cat 10): they read
	 * each other whatever their subject, as a person who saw the link would.
	 */
	private async linked(a: string, b: string): Promise<boolean> {
		if (a === b) return false;
		const [started, messaged] = await Promise.all([
			this.prisma.investigation.count({
				where: {
					OR: [
						{ id: a, parentId: b },
						{ id: b, parentId: a },
					],
				},
			}),
			this.prisma.threadMessage.count({
				where: {
					OR: [
						{ fromId: a, toId: b },
						{ fromId: b, toId: a },
					],
				},
			}),
		]);
		return started + messaged > 0;
	}

	/** Whether `runId` may read `threadId`: pl_thread_read's rule, which messaging and Stop follow too. */
	async canRead(runId: string, threadId: string): Promise<boolean> {
		return !!(await this.readThread(runId, threadId));
	}

	/** Sequence numbers are local to a branch. Page the engine branch in order. */
	private async stepsPage(
		id: string,
		page: { afterSeq?: number; limit: number },
		db: Prisma.TransactionClient | PrismaService = this.prisma,
	): Promise<NonNullable<ThreadView["page"]>> {
		const rows = await db.investigationEvent.findMany({
			where: {
				foldedBy: null,
				investigationId: id,
				branchId: "run",
				seq: { gt: page.afterSeq ?? -1 },
				event: { contains: '"kind":"agent_step"' },
			},
			orderBy: { seq: "asc" },
			take: page.limit + 1,
			select: { seq: true, event: true },
		});
		const steps = rows.slice(0, page.limit).flatMap((r) => {
			const ev = safeParseJsonObject(r.event);
			return typeof ev?.text === "string" && ev.text.trim()
				? [{ seq: r.seq, text: ev.text.slice(0, STEP_CHARS) }]
				: [];
		});
		const last = rows[Math.min(rows.length, page.limit) - 1];
		return {
			steps,
			nextSeq: rows.length > page.limit && last ? last.seq : null,
		};
	}

	private async readThread(
		runId: string,
		threadId: string,
		page?: { afterSeq?: number; limit: number },
	): Promise<ThreadView | null> {
		const member = await this.linked(runId, threadId);
		const view = await this.threadBody(runId, threadId, member);
		if (!view) return null;
		if (view.kind === "chat" && view.status === "completed") {
			// A wake can resume the chat after the access check. Read completion and both projections together.
			return this.prisma.$transaction(async (tx) => {
				const chat = await tx.investigation.findUnique({
					where: { id: threadId, kind: "chat", status: "completed" },
					select: { id: true, harness: true, model: true, eventsLost: true },
				});
				if (!chat) return null;
				return {
					...view,
					answer: chat.eventsLost ? null : await this.chatAnswer(tx, chat),
					...(chat.eventsLost ? { eventsLost: chat.eventsLost } : {}),
					...(page ? { page: await this.stepsPage(threadId, page, tx) } : {}),
				};
			});
		}
		return page && member
			? { ...view, page: await this.stepsPage(view.id, page) }
			: view;
	}

	private async chatAnswer(
		tx: Prisma.TransactionClient,
		row: {
			id: string;
			harness: string | null;
			model: string | null;
		},
	): Promise<NonNullable<ThreadView["answer"]> | null> {
		// A prompt or tool call can end a turn without a reply. Never reach past it for older prose.
		const [last] = await tx.$queryRaw<
			{ seq: bigint; branchId: string; event: string }[]
		>`
			SELECT seq, branchId, event FROM thread_events
			WHERE threadId = ${row.id} AND foldedBy IS NULL AND branchId = 'run'
				AND json_extract(event, '$.path') = '[]'
				AND json_extract(event, '$.kind') IN ('agent_step', 'operator_message', 'turn_input')
			ORDER BY seq DESC LIMIT 1`;
		if (!last) return null;
		const step = safeParseJsonObject(last.event);
		if (
			step?.kind !== "agent_step" ||
			typeof step.text !== "string" ||
			!step.text.trim() ||
			!Array.isArray(step.toolCalls) ||
			step.toolCalls.length
		)
			return null;
		return {
			branchId: last.branchId,
			seq: Number(last.seq),
			text: step.text.slice(0, STEP_CHARS),
			truncated: step.text.length > STEP_CHARS,
			agent: row.harness,
			model: row.model,
		};
	}

	private async threadBody(
		runId: string,
		threadId: string,
		member: boolean,
	): Promise<ThreadView | null> {
		const scope = member ? null : await this.scopeOf(runId);
		if (!scope && !member) return null;
		const row = await this.prisma.investigation.findUnique({
			where: { id: threadId },
			select: {
				id: true,
				kind: true,
				status: true,
				summary: true,
				rootCause: true,
				report: true,
				error: true,
				serviceId: true,
				repositoryId: true,
				incident: { select: { id: true, serviceId: true } },
			},
		});
		if (!row) return null;
		const own = scope?.incident;
		if (!scope) {
			// A linked thread: readable whatever its subject.
		} else if (own) {
			// A scheduled check's run has no incident (#984), so no incident makes it readable.
			if (!row.incident) return null;
			// Readable on this run's incident, or on another incident of one of its services.
			if (
				row.incident.id !== own.id &&
				(!row.incident.serviceId ||
					!scope.serviceIds.includes(row.incident.serviceId))
			)
				return null;
		} else if (!inScope(scope, row)) return null;
		const head = { id: row.id, kind: row.kind, status: row.status };
		if (row.status === "completed") {
			if (row.kind === "chat")
				return {
					...head,
					report: null,
					steps: [],
					error: null,
				};
			const report = parseWith(InvestigationReportSchema, row.report);
			return {
				...head,
				report: {
					summary: report?.summary ?? row.summary,
					rootCause: report?.rootCause ?? row.rootCause,
					hypotheses: (report?.hypotheses ?? []).map((h) => ({
						statement: h.statement,
						status: h.status,
					})),
					nextSteps: (report?.nextSteps ?? []).map((n) => ({
						title: n.title,
						detail: n.detail,
					})),
					culprit: report?.culprit ?? null,
				},
				steps: [],
				error: null,
			};
		}
		// A live thread gives its status only: another run's unfinished reasoning is not evidence.
		if (isWorkflowLive(row.status))
			return { ...head, report: null, steps: [], error: null };
		const events = await this.prisma.investigationEvent.findMany({
			where: {
				foldedBy: null,
				investigationId: row.id,
				event: { contains: '"kind":"agent_step"' },
			},
			orderBy: { seq: "desc" },
			take: THREAD_STEP_ROWS,
			select: { event: true },
		});
		const steps = events
			.flatMap((e) => {
				const ev = safeParseJsonObject(e.event);
				return ev?.kind === "agent_step" &&
					typeof ev.text === "string" &&
					ev.text.trim()
					? [ev.text.slice(0, STEP_CHARS)]
					: [];
			})
			.slice(0, THREAD_STEPS)
			.reverse();
		return { ...head, report: null, steps, error: row.error };
	}

	private async timeline(
		runId: string,
		limit: number,
	): Promise<{
		incident: number;
		total: number;
		entries: TimelineItem[];
	} | null> {
		const incident = await this.runIncident(runId);
		if (!incident) return null;
		const where = { incidentId: incident.id };
		const [rows, total] = await Promise.all([
			this.prisma.timelineEntry.findMany({
				where,
				orderBy: { occurredAt: "desc" },
				take: limit,
				select: {
					type: true,
					title: true,
					description: true,
					source: true,
					occurredAt: true,
				},
			}),
			this.prisma.timelineEntry.count({ where }),
		]);
		return {
			incident: incident.number,
			total,
			entries: [...rows].reverse().map((r) => ({
				type: r.type,
				source:
					r.source === "user"
						? "operator"
						: r.source === "ai_worker"
							? "agent"
							: "system",
				text: (r.description ? `${r.title}: ${r.description}` : r.title).slice(
					0,
					TIMELINE_TEXT_CHARS,
				),
				at: r.occurredAt.toISOString(),
			})),
		};
	}

	private async changeScope(runId: string): Promise<{
		number?: number;
		triggeredAt?: string;
		services: string[];
	} | null> {
		const scope = await this.scopeOf(runId);
		if (!scope) return null;
		const { incident, serviceIds: ids } = scope;
		const services = ids.length
			? await this.prisma.service.findMany({
					where: { id: { in: ids } },
					select: { name: true },
					orderBy: { name: "asc" },
				})
			: [];
		const names = services.map((s) => s.name);
		return incident
			? {
					number: incident.number,
					triggeredAt: incident.triggeredAt.toISOString(),
					services: names,
				}
			: { services: names };
	}

	private async changesIn(q: {
		services: string[];
		from: string;
		to: string;
		limit: number;
	}): Promise<{ unknown: string[]; changes: ChangeItem[] }> {
		const found = await this.prisma.service.findMany({
			where: { name: { in: q.services } },
			select: { id: true, name: true },
		});
		const unknown = q.services.filter((n) => !found.some((s) => s.name === n));
		if (unknown.length) return { unknown, changes: [] };
		const rows = await this.prisma.changeEvent.findMany({
			where: {
				serviceId: { in: found.map((s) => s.id) },
				timestamp: { gte: new Date(q.from), lte: new Date(q.to) },
			},
			orderBy: { timestamp: "desc" },
			take: q.limit,
			select: {
				type: true,
				source: true,
				timestamp: true,
				description: true,
				metadata: true,
				service: { select: { name: true } },
			},
		});
		return {
			unknown: [],
			changes: rows.map((c) => ({
				type: c.type,
				source: c.source,
				at: c.timestamp.toISOString(),
				service: c.service?.name ?? null,
				description: c.description,
				...changeFacts(c.metadata),
			})),
		};
	}

	private async serviceView(name: string): Promise<ServiceView | null> {
		const s = await this.prisma.service.findUnique({
			where: { name },
			select: {
				name: true,
				displayName: true,
				type: true,
				tier: true,
				team: true,
				slackChannel: true,
				tags: true,
				repositories: {
					select: {
						subPath: true,
						repository: { select: { fullName: true, defaultBranch: true } },
					},
					take: SERVICE_LINKS,
				},
				dependencies: {
					select: {
						criticality: true,
						dependency: { select: { name: true } },
					},
					take: SERVICE_LINKS,
				},
				dependents: {
					select: {
						criticality: true,
						dependent: { select: { name: true } },
					},
					take: SERVICE_LINKS,
				},
			},
		});
		if (!s) return null;
		let tags: string[] = [];
		try {
			const parsed: unknown = s.tags ? JSON.parse(s.tags) : [];
			if (Array.isArray(parsed))
				tags = parsed.filter((t): t is string => typeof t === "string");
		} catch {
			// A tags column that is not JSON reads as no tags.
		}
		return {
			name: s.name,
			displayName: s.displayName,
			type: s.type,
			tier: s.tier,
			team: s.team,
			slackChannel: s.slackChannel,
			tags,
			repos: s.repositories.map((r) => ({
				name: r.repository.fullName,
				subPath: r.subPath,
				branch: r.repository.defaultBranch,
			})),
			dependsOn: s.dependencies.map((d) => ({
				name: d.dependency.name,
				criticality: d.criticality,
			})),
			dependedOnBy: s.dependents.map((d) => ({
				name: d.dependent.name,
				criticality: d.criticality,
			})),
		};
	}

	/**
	 * Whose files a run reads: its incident's, else its own, whatever the subject (#1024).
	 * Undefined when there is no such run.
	 */
	private async fileOwner(
		runId: string,
	): Promise<{ id: string; number: number } | null | undefined> {
		const scope = await this.scopeOf(runId);
		if (scope) return scope.incident;
		const run = await this.prisma.investigation.findUnique({
			where: { id: runId },
			select: { id: true },
		});
		return run ? null : undefined;
	}

	private async attachmentsOf(
		runId: string,
	): Promise<{ incident?: number; attachments: AttachmentItem[] } | null> {
		const incident = await this.fileOwner(runId);
		if (incident === undefined) return null;
		const rows = await this.prisma.attachment.findMany({
			where: filesOf(runId, incident),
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
			...(incident ? { incident: incident.number } : {}),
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
		const incident = await this.fileOwner(runId);
		if (incident === undefined) return null;
		const row = await this.prisma.attachment.findFirst({
			where: { id, ...filesOf(runId, incident) },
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

	private async similarTo(
		runId: string,
		limit: number,
	): Promise<{ incident: number; similar: SimilarIncident[] } | null> {
		const incident = await this.runIncident(runId);
		if (!incident) return null;
		const scored = await this.prisma.incidentSimilarity.findMany({
			where: { incidentId: incident.id },
			orderBy: [{ similarityScore: "desc" }, { calculatedAt: "desc" }],
			take: limit,
			select: {
				similarIncidentId: true,
				similarityScore: true,
				matchFactors: true,
			},
		});
		const rows = scored.length
			? await this.prisma.incident.findMany({
					where: { id: { in: scored.map((s) => s.similarIncidentId) } },
					select: {
						id: true,
						number: true,
						title: true,
						status: true,
						resolvedAt: true,
						actualCause: true,
						actualCauseCategory: true,
						service: { select: { name: true } },
					},
				})
			: [];
		const byId = new Map(rows.map((r) => [r.id, r]));
		return {
			incident: incident.number,
			similar: scored.flatMap((s) => {
				const r = byId.get(s.similarIncidentId);
				if (!r) return [];
				const matched = safeParseJsonObject(s.matchFactors)?.matchedOn;
				return [
					{
						number: r.number,
						title: r.title,
						service: r.service?.name ?? null,
						status: r.status,
						resolvedAt: r.resolvedAt?.toISOString() ?? null,
						actualCause: r.actualCause
							? { cause: r.actualCause, category: r.actualCauseCategory }
							: null,
						similarityScore: s.similarityScore,
						matchedOn: Array.isArray(matched)
							? matched.filter((m): m is string => typeof m === "string")
							: [],
					},
				];
			}),
		};
	}

	private async pastFixes(
		runId: string,
		limit: number,
	): Promise<{ incident?: number; fixes: PastFix[] } | null> {
		const scope = await this.scopeOf(runId);
		if (!scope) return null;
		const { incident, serviceIds } = scope;
		const owned = incident
			? serviceIds.length
				? { incident: { serviceId: { in: serviceIds } } }
				: null
			: ownedBy(scope).length
				? { OR: ownedBy(scope) }
				: null;
		const rows = owned
			? await this.prisma.recommendation.findMany({
					where: { investigation: { id: { not: runId }, ...owned } },
					orderBy: { createdAt: "desc" },
					take: limit,
					select: {
						id: true,
						investigationId: true,
						title: true,
						description: true,
						priority: true,
						category: true,
						status: true,
						implementedAt: true,
						investigation: {
							select: { incident: { select: { id: true, number: true } } },
						},
					},
				})
			: [];
		// A scheduled check's run has no incident (#984): an incident run leaves its fixes out.
		const recs = rows.flatMap(({ investigation: { incident: cited }, ...r }) =>
			cited || !incident ? [{ ...r, incident: cited }] : [],
		);
		// A check is on the timeline of the incident whose run it was, in FixesService's own metadata.
		const checks = recs.length
			? await this.prisma.timelineEntry.findMany({
					where: {
						incidentId: {
							in: [
								...new Set(
									recs.flatMap((r) => (r.incident ? [r.incident.id] : [])),
								),
							],
						},
						type: "custom",
						metadata: { contains: '"event":"fix_check"' },
					},
					orderBy: { occurredAt: "desc" },
					take: FIX_CHECK_ROWS,
					select: { metadata: true, occurredAt: true },
				})
			: [];
		const checked = checks.flatMap((c) => {
			const m = safeParseJsonObject(c.metadata);
			const verdict = FixVerdictSchema.safeParse(m?.verdict);
			return typeof m?.stepId === "string" && verdict.success
				? [{ stepId: m.stepId, verdict: verdict.data, at: c.occurredAt }]
				: [];
		});
		return {
			...(incident ? { incident: incident.number } : {}),
			fixes: recs.map((r) => {
				// Newest first, so the first check since it was applied is the latest.
				const last = checked.find(
					(c) =>
						c.stepId === r.id && (!r.implementedAt || c.at >= r.implementedAt),
				);
				return {
					id: r.id,
					title: r.title,
					detail: r.description,
					incident: r.incident?.number ?? null,
					investigationId: r.investigationId,
					status: r.status === "completed" ? "applied" : r.status,
					priority: r.priority,
					category: r.category,
					appliedAt: r.implementedAt?.toISOString() ?? null,
					lastCheck: last
						? { verdict: last.verdict, at: last.at.toISOString() }
						: null,
				};
			}),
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
			repos: (ws?.repos ?? []).map((r) => ({
				name: r.name,
				subPath: r.subPath,
				branch: r.branch,
				commit: r.head,
				services: r.services,
			})),
		};
	}

	private async incident(q: {
		runId: string;
		number?: number;
	}): Promise<IncidentView | null> {
		const select = {
			id: true,
			number: true,
			title: true,
			status: true,
			severity: true,
			description: true,
			triggeredAt: true,
			serviceId: true,
			service: { select: { name: true } },
			alerts: {
				select: {
					title: true,
					severity: true,
					labels: true,
					triggeredAt: true,
					serviceId: true,
				},
				orderBy: { triggeredAt: "asc" as const },
				take: 50,
			},
		};
		const row = q.number
			? await this.prisma.incident.findUnique({
					where: { number: q.number },
					select,
				})
			: (
					await this.prisma.investigation.findUnique({
						where: { id: q.runId },
						select: { incident: { select } },
					})
				)?.incident;
		if (!row) return null;
		// Every alert's service, not just the 50 shown, so a late one still brings its changes (#848).
		const serviceIds = await this.serviceIdsOf(row.id, row.serviceId);
		const changes = serviceIds.length
			? await this.prisma.changeEvent.findMany({
					where: {
						serviceId: { in: serviceIds },
						timestamp: {
							gte: new Date(row.triggeredAt.getTime() - CHANGES_BEFORE_MS),
							lte: clock.date(),
						},
					},
					orderBy: { timestamp: "desc" },
					take: CHANGES_TAKE,
					select: {
						type: true,
						source: true,
						timestamp: true,
						description: true,
						metadata: true,
						service: { select: { name: true } },
					},
				})
			: [];
		return {
			number: row.number,
			title: row.title,
			status: row.status,
			severity: row.severity,
			service: row.service?.name ?? null,
			triggeredAt: row.triggeredAt.toISOString(),
			description: row.description,
			alerts: row.alerts.map((a) => ({
				title: a.title,
				severity: a.severity,
				labels: safeParseJsonObject(a.labels) ?? null,
				triggeredAt: a.triggeredAt.toISOString(),
			})),
			changes: changes.map((c) => ({
				type: c.type,
				source: c.source,
				timestamp: c.timestamp.toISOString(),
				service: c.service?.name ?? null,
				description: c.description,
				...changeFacts(c.metadata),
			})),
		};
	}

	private async searchInvestigations(
		q: InvestigationsQuery,
	): Promise<PastInvestigation[]> {
		const text = { contains: q.query };
		const rows = await this.prisma.investigation.findMany({
			where: {
				id: { not: q.excludeRunId },
				status: "completed",
				AND: [
					{
						OR: [
							{ summary: text },
							{ rootCause: text },
							{ title: text },
							{ incident: { title: text } },
							{ incident: { description: text } },
							{ incident: { actualCause: text } },
						],
					},
					// A service check is found by its own service too (#979).
					...(q.service
						? [
								{
									OR: [
										{
											incident: {
												service: {
													OR: [{ name: q.service }, { displayName: q.service }],
												},
											},
										},
										{
											service: {
												OR: [{ name: q.service }, { displayName: q.service }],
											},
										},
									],
								},
							]
						: []),
				],
			},
			orderBy: { completedAt: "desc" },
			take: q.limit,
			select: {
				id: true,
				completedAt: true,
				summary: true,
				rootCause: true,
				rootCauseCategory: true,
				incident: {
					select: {
						number: true,
						title: true,
						actualCause: true,
						actualCauseCategory: true,
						service: { select: { name: true } },
					},
				},
			},
		});
		return rows.map((r) => ({
			investigationId: r.id,
			incident: r.incident
				? {
						number: r.incident.number,
						title: r.incident.title,
						service: r.incident.service?.name ?? null,
					}
				: null,
			completedAt: r.completedAt?.toISOString() ?? null,
			agentFinding: {
				summary: r.summary,
				rootCause: r.rootCause,
				category: r.rootCauseCategory,
			},
			operatorRecordedCause: r.incident?.actualCause
				? {
						cause: r.incident.actualCause,
						category: r.incident.actualCauseCategory,
					}
				: null,
		}));
	}
}
