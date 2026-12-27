// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { INestApplicationContext } from "@nestjs/common";
import type { Schedule, ScheduleInput, ScheduleTick } from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import type { Express } from "express";
import { installFakeAgent } from "../../../../../scripts/fakes/fake-acp-agent.mjs";

// Set at import, before anything reads the config: a spec that imports app code
// first would otherwise open ~/.prismalens. `boot()` refuses if that happened.
const WORKSPACE = mkdtempSync(join(tmpdir(), "pl-scenario-"));
const DATA_DIR = join(WORKSPACE, "data");
process.env.PRISMALENS_HOME = DATA_DIR;
const TMP_VARS = ["TMPDIR", "TEMP", "TMP"] as const;
const SYSTEM_TMP = TMP_VARS.map((k) => process.env[k]);

export interface Thread {
	id: string;
	status: string;
	triggerType?: string | null;
	/** The harness's own session id, kept only when it can be loaded again (#747). */
	acpSessionId?: string | null;
	error?: string | null;
}

/** PrismaLens on an empty workspace: real SQLite and HTTP, the fake agent on PATH. */
export class ScenarioApp {
	readonly workspace = WORKSPACE;
	private app: INestApplicationContext | null = null;
	/** What the running app holds: closing it is a stop. */
	private scope = Scope.makeUnsafe();
	/** The running app's Express app: a scenario reads what it registered. */
	express: Express | null = null;
	private cookie = "";
	url = "";

	/** `mcp`: the fake agent takes the gateway, so its sessions can call PrismaLens's tools. */
	constructor(opts: { mcp?: boolean } = {}) {
		const bin = join(this.workspace, "harness-bin");
		mkdirSync(bin);
		installFakeAgent(bin, {
			session: "success",
			stateDir: this.fakeState,
			...(opts.mcp ? { mcp: true } : {}),
		});
		Object.assign(process.env, {
			PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
			PRISMALENS_TELEMETRY: "off",
			PRISMALENS_LOG_CONSOLE: "quiet",
		});
		// Another test process sweeps the system temp folder by its own clock, which a faked Date disagrees with (#1372).
		const tmp = join(this.workspace, "tmp");
		mkdirSync(tmp);
		for (const k of TMP_VARS) process.env[k] = tmp;
		delete process.env.PRISMALENS_SEED_DEMO;
	}

	async boot({ pauseDispatch = false } = {}): Promise<void> {
		const { getConfig } = await import("../../../src/host/config/index.js");
		if (!getConfig().PRISMALENS_DB_URL.includes(DATA_DIR)) {
			throw new Error(
				`refusing to boot: the config was read before the scenario workspace was set (${getConfig().PRISMALENS_DB_URL})`,
			);
		}
		const { runMigrations } = await import(
			"../../../src/store/migrator/index.js"
		);
		await runMigrations({ log: () => {} });
		const { openServices } = await import("../../../src/bootstrap/services.js");
		const { serveHttp } = await import("../../../src/transport/http/app.js");
		const { HttpServerHost } = await import(
			"../../../src/transport/http/server-host.js"
		);
		this.scope = Scope.makeUnsafe();
		const app = await Effect.runPromise(
			Scope.provide(openServices({ logger: ["error"] }), this.scope),
		);
		this.express = await serveHttp(app);
		const { server } = app.get(HttpServerHost);
		// Client and server share this event loop: after a block, an idle socket the server timed out
		// is still pooled and the next request on it gets ECONNRESET. So the server never times it out.
		server.keepAliveTimeout = 600_000;
		if (pauseDispatch) {
			const { AdmissionService } = await import(
				"../../../src/bootstrap/lifecycle/admission.service.js"
			);
			app.get(AdmissionService).drain();
		}
		await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
		const { port } = server.address() as { port: number };
		this.url = `http://127.0.0.1:${port}`;
		this.app = app;
		// The first boot only: a restart reads what the workspace already stored.
		if (!this.cookie) {
			await this.pair();
			await this.seedFakeAdapters();
		}
	}

	async seedFakeAdapters(): Promise<void> {
		const { HARNESS_IDS, HARNESS_REGISTRY } = await import(
			"@prismalens/wire/config/harness"
		);
		const { setting } = await this.prisma();
		const row = await setting.findUnique({ where: { key: "HARNESS" } });
		const stored = JSON.parse(row?.value ?? '{"harness":"auto"}');
		// The fake adapters are on PATH and need opting in. Written directly: updateSettings
		// probes each changed agent, and Auto then ranks that one above the unprobed rest.
		const value = JSON.stringify({
			...stored,
			ownAdapter: {
				...Object.fromEntries(
					HARNESS_IDS.filter((id) => HARNESS_REGISTRY[id].adapterPackage).map(
						(id) => [id, true],
					),
				),
				...stored.ownAdapter,
			},
		});
		await setting.upsert({
			where: { key: "HARNESS" },
			update: { value, type: "json" },
			create: { key: "HARNESS", value, type: "json", category: "ai" },
		});
	}

	/** Dispatch's admission, which an update install drains (#724). */
	async admission() {
		if (!this.app) throw new Error("PrismaLens is not running");
		const { AdmissionService } = await import(
			"../../../src/bootstrap/lifecycle/admission.service.js"
		);
		return this.app.get(AdmissionService);
	}

	async stop(): Promise<void> {
		await Effect.runPromise(Scope.close(this.scope, Exit.void));
		this.app = null;
	}

	/** The running app's database; every job and run lives here. */
	async prisma() {
		if (!this.app) throw new Error("PrismaLens is not running");
		const { PrismaService } = await import(
			"../../../src/store/prisma/prisma.service.js"
		);
		return this.app.get(PrismaService);
	}

	/** Runs one dispatch pass: the loop has no poll timer, so a job moved to now waits for one (#981). */
	async tick(): Promise<void> {
		if (!this.app) throw new Error("PrismaLens is not running");
		const { DispatchService } = await import(
			"../../../src/threads/dispatch/dispatch.service.js"
		);
		await this.app.get(DispatchService)["dispatcher"].tick();
	}

	/** The running app's session lifecycle: a scenario runs a wake pass at a chosen time (#1024). */
	async sessions() {
		if (!this.app) throw new Error("PrismaLens is not running");
		const { SessionLifecycleService } = await import(
			"../../../src/automation/wakes/session-lifecycle.service.js"
		);
		return this.app.get(SessionLifecycleService);
	}

	/** Makes this process read as having run since `startedAt`, so its stop is not a boot loop (#981). */
	async ranSince(startedAt: Date): Promise<void> {
		if (!this.app) throw new Error("PrismaLens is not running");
		const { RuntimeLifecycleService } = await import(
			"../../../src/bootstrap/lifecycle/runtime-lifecycle.service.js"
		);
		Object.assign(this.app.get(RuntimeLifecycleService), { startedAt });
	}

	async dispose(): Promise<void> {
		await this.stop();
		TMP_VARS.forEach((k, i) => {
			const v = SYSTEM_TMP[i];
			if (v === undefined) delete process.env[k];
			else process.env[k] = v;
		});
		// Windows keeps a just-closed SQLite or log handle on the directory for a moment (EPERM/EBUSY).
		rmSync(this.workspace, {
			recursive: true,
			force: true,
			maxRetries: 10,
			retryDelay: 200,
		});
	}

	async scheduledRun(
		name: string,
		brief: string,
		accessLevel: "supervised" | null = null,
	): Promise<string> {
		const input: ScheduleInput = {
			name,
			repositoryId: null,
			brief,
			recurrence: { type: "cron", expr: "0 9 1 1 *", timezone: "UTC" },
			harness: "claude-code",
			model: null,
			effort: null,
			accessLevel,
			missedPolicy: "run_once",
			catchUpMinutes: 60,
		};
		const schedule = await this.api<Schedule>("/schedules", {
			method: "POST",
			body: input,
		});
		const tick = await this.api<ScheduleTick>(`/schedules/${schedule.id}/run`, {
			method: "POST",
		});
		if (!tick.run)
			throw new Error(`no run for the tick: ${JSON.stringify(tick)}`);
		return tick.run.id;
	}

	async startChat(
		text: string,
		accessLevel: "supervised" | "auto" = "supervised",
	): Promise<string> {
		const { threadId } = await this.api<{ threadId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text, accessLevel },
		});
		return threadId;
	}

	async api<T>(
		path: string,
		init: { method?: string; body?: unknown } = {},
	): Promise<T> {
		const send = () =>
			fetch(`${this.url}/api${path}`, {
				method: init.method ?? "GET",
				headers: {
					"content-type": "application/json",
					origin: this.url,
					cookie: this.cookie,
				},
				body: init.body === undefined ? undefined : JSON.stringify(init.body),
			});
		// A GET whose socket resets (ECONNRESET seen on a loaded machine) is safe to send once more (#937).
		const res = await send().catch((e: unknown) => {
			if ((init.method ?? "GET") !== "GET" || (e as Error).cause === undefined)
				throw e;
			if ((e as { cause: { code?: string } }).cause.code !== "ECONNRESET")
				throw e;
			return send();
		});
		const text = await res.text();
		if (!res.ok)
			throw new Error(
				`${init.method ?? "GET"} ${path} → ${res.status}: ${text.slice(0, 300)}`,
			);
		return (text ? JSON.parse(text) : undefined) as T;
	}

	/** Uploads a text file as this paired device, the way the browser does. */
	async upload(
		path: string,
		text: string,
		name: string,
	): Promise<{ id: string }> {
		const body = new FormData();
		body.append(
			"file",
			new File([text], `${name}.txt`, { type: "text/plain" }),
		);
		const res = await fetch(`${this.url}/api${path}`, {
			method: "POST",
			headers: { origin: this.url, cookie: this.cookie },
			body,
		});
		const out = await res.text();
		if (!res.ok)
			throw new Error(`POST ${path} → ${res.status}: ${out.slice(0, 300)}`);
		return JSON.parse(out) as { id: string };
	}

	/** This app's own fake-agent state, so a capability one scenario turns on stays here (#1024). */
	get fakeState(): string {
		return join(this.workspace, "fake-agent-state");
	}

	/** Uploads any file as this paired device (#1024: not only text). */
	async uploadFile(
		path: string,
		file: File,
	): Promise<{ id: string; mimeType: string }> {
		const body = new FormData();
		body.append("file", file);
		const res = await fetch(`${this.url}/api${path}`, {
			method: "POST",
			headers: { origin: this.url, cookie: this.cookie },
			body,
		});
		const out = await res.text();
		if (!res.ok)
			throw new Error(`POST ${path} → ${res.status}: ${out.slice(0, 300)}`);
		return JSON.parse(out) as { id: string; mimeType: string };
	}

	/** The running app's ask seat (#1024): a scenario opens a tool's ask as surface F does. */
	async asks() {
		if (!this.app) throw new Error("PrismaLens is not running");
		const { AsksService } = await import(
			"../../../src/threads/asks/asks.service.js"
		);
		return this.app.get(AsksService);
	}

	/** The running app's gateway: a scenario reads what a run's tools answer. */
	async gateway() {
		if (!this.app) throw new Error("PrismaLens is not running");
		const { GatewayService } = await import(
			"../../../src/transport/gateway/gateway.service.js"
		);
		return this.app.get(GatewayService);
	}

	/** A request as this paired device, answered raw, so a test can read a refusal's body (#1024). */
	async fetchAs(
		method: string,
		path: string,
		body: unknown,
		signal?: AbortSignal,
	): Promise<Response> {
		return fetch(`${this.url}/api${path}`, {
			...(signal ? { signal } : {}),
			method,
			headers: {
				"content-type": "application/json",
				origin: this.url,
				cookie: this.cookie,
			},
			body: JSON.stringify(body),
		});
	}

	/** A provider of the running app, or undefined when nothing provides it. */
	resolve<T>(token: unknown): T | undefined {
		if (!this.app) throw new Error("PrismaLens is not running");
		try {
			return this.app.get(token as never, { strict: false }) as T;
		} catch {
			return undefined;
		}
	}

	/** A GET as this paired device, answered raw: for a stream or an error body. */
	async fetchRaw(
		path: string,
		signal?: AbortSignal,
		headers?: Record<string, string>,
	): Promise<Response> {
		return fetch(`${this.url}/api${path}`, {
			headers: { ...headers, origin: this.url, cookie: this.cookie },
			...(signal ? { signal } : {}),
		});
	}

	private async pair(): Promise<void> {
		const { createPairingLink, OPERATOR_SCOPES, prismaPairingStore } =
			await import("../../../src/host/auth/index.js");
		const { PrismaService } = await import(
			"../../../src/store/prisma/prisma.service.js"
		);
		if (!this.app) throw new Error("PrismaLens is not running");
		const link = await createPairingLink(
			prismaPairingStore(this.app.get(PrismaService)),
			{
				label: "scenario",
				scopes: OPERATOR_SCOPES,
			},
		);
		const res = await fetch(`${this.url}/api/pairing/redeem`, {
			method: "POST",
			headers: { "content-type": "application/json", origin: this.url },
			body: JSON.stringify({ token: link.token, name: "scenario" }),
		});
		const cookie = res.headers
			.getSetCookie()
			.find((c) => c.startsWith("prismalens.device."));
		if (res.status !== 200 || !cookie)
			throw new Error(`pairing failed: ${res.status}`);
		this.cookie = cookie.split(";")[0];
	}

	localRepo(name: string): string {
		const repo = join(this.workspace, `repo-${name}`);
		mkdirSync(repo);
		writeFileSync(join(repo, "README.md"), `# ${name}\n`);
		const git = (...args: string[]) =>
			execFileSync(
				"git",
				["-c", "user.name=t", "-c", "user.email=t@t", ...args],
				{ cwd: repo },
			);
		git("init", "-q", "-b", "main");
		git("add", ".");
		git("commit", "-q", "-m", "init");
		return repo;
	}

	async projectWithRepo(name: string): Promise<{ id: string }> {
		return this.api<{ id: string }>("/repositories/source", {
			method: "POST",
			body: { source: this.localRepo(name) },
		});
	}

	/** A run that ended limited or blocked, once its wake and stop events exist: the lifecycle listener writes them just after the row is terminal. */
	async stopRecorded(id: string, timeoutMs = 30_000): Promise<Thread> {
		const stopped = await eventually(
			() => this.thread(id),
			(i) => !["pending", "running"].includes(i.status),
			"the run to stop",
			timeoutMs,
		);
		const { endReason } = stopped as Thread & { endReason?: string };
		if (endReason !== "limited" && endReason !== "blocked") return stopped;
		await eventually(
			async () => ({
				session: (
					await this.api<{ session: { limit?: unknown } }>(`${threadPath(id)}`)
				).session,
				events: (
					await this.api<{ events: { kind: string }[] }>(
						`${threadPath(id)}/events?limit=200`,
					)
				).events,
			}),
			(r) =>
				r.session.limit !== undefined &&
				r.events.some(
					(e) => e.kind === "provider_blocked" || e.kind === "resume_scheduled",
				),
			"the stop's session.limit and wake events",
			timeoutMs,
		);
		return stopped;
	}

	async thread(id: string): Promise<Thread> {
		const body = await this.api<{ thread?: Thread } & Thread>(
			`${threadPath(id)}`,
		);
		return body.thread ?? body;
	}
}

const POLL_MS = 500;

export async function eventually<T>(
	read: () => Promise<T>,
	ok: (value: T) => boolean,
	what: string,
	timeoutMs = 15_000,
): Promise<T> {
	// performance.now(): a replay fakes Date, which would never reach a Date.now() deadline.
	const deadline = performance.now() + timeoutMs;
	let last: T | undefined;
	while (performance.now() < deadline) {
		last = await read();
		if (ok(last)) return last;
		// One oRPC handler serves a whole contract, so polls share its 10/s throttle
		// bucket with the test's next call; 100ms polling tripped 429s on macOS CI.
		await new Promise((r) => setTimeout(r, POLL_MS));
	}
	throw new Error(
		`timed out after ${timeoutMs}ms waiting for ${what}; last: ${JSON.stringify(last)}`,
	);
}
