// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The order the real services start and stop in. Each hook a service has only records its call here. */
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { Hooks } from "./wiring/order.js";
import type { Services } from "./wiring/services.js";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const HOOKS = [
	"onModuleInit",
	"onApplicationBootstrap",
	"onModuleDestroy",
	"beforeApplicationShutdown",
	"onApplicationShutdown",
] as const satisfies readonly (keyof Hooks)[];

let calls: string[] = [];
/** What a call does besides being recorded, by its `service.hook`. */
let effects: Record<string, () => unknown> = {};
const record = (call: string) => async () => {
	calls.push(call);
	await effects[call]?.();
};

vi.mock("./wiring/services.js", async (original) => {
	const real = await original<typeof import("./wiring/services.js")>();
	return {
		buildServices(http: Services["http"]) {
			const services = real.buildServices(http);
			for (const [name, service] of Object.entries(services) as [string, Hooks][])
				for (const hook of HOOKS)
					if (service[hook]) service[hook] = record(`${name}.${hook}`);
			http.close = record("http.close");
			return services;
		},
	};
});

const { buildRuntime, failureLines } = await import("./services.js");

const startRuntime = async () => {
	const runtime = await buildRuntime();
	await runtime.start();
	return runtime;
};

const INIT = [
	"prisma",
	"runtimeLifecycle",
	"streamRelay",
	"dispatch",
	"inbox",
	"sessions",
	"agentInstalls",
	"images",
	"integrations",
	"tokenRefresh",
	"update",
	"toolAsks",
	"runWorkspaces",
	"cron",
	"remoteBranches",
	"pullRequests",
	"threadLifecycle",
	"prSubscriptions",
	"treeGateway",
	"threadTools",
].map((name) => `${name}.onModuleInit`);
const BOOTSTRAP = [
	"previews",
	"telemetry",
	"runtimeLifecycle",
	"harness",
	"harnessRefresh",
	"drafts",
	"schedules",
	"proposals",
	"threadTree",
	"browser",
	"push",
	"attention",
].map((name) => `${name}.onApplicationBootstrap`);
const STOP = [
	"browser.onModuleDestroy",
	"desktopBrowser.onModuleDestroy",
	"threadTree.onModuleDestroy",
	"prSubscriptions.onModuleDestroy",
	"threadLifecycle.onModuleDestroy",
	"remoteBranches.onModuleDestroy",
	"schedules.onModuleDestroy",
	"cron.onModuleDestroy",
	"runWorkspaces.onModuleDestroy",
	"drafts.onModuleDestroy",
	"update.onModuleDestroy",
	"tokenRefresh.onModuleDestroy",
	"harnessRefresh.onModuleDestroy",
	"streamRelay.onModuleDestroy",
	"telemetry.onModuleDestroy",
	"attention.beforeApplicationShutdown",
	"push.beforeApplicationShutdown",
	"dispatch.beforeApplicationShutdown",
	"runtimeLifecycle.beforeApplicationShutdown",
	"http.close",
	"outsideApps.onApplicationShutdown",
	"terminal.onApplicationShutdown",
	"prisma.onApplicationShutdown",
];
/** What a start that got as far as the inbox has to stop. */
const STOP_TO_INBOX = [
	"streamRelay.onModuleDestroy",
	"telemetry.onModuleDestroy",
	"dispatch.beforeApplicationShutdown",
	"runtimeLifecycle.beforeApplicationShutdown",
	"http.close",
	"prisma.onApplicationShutdown",
];
const TO_INBOX = INIT.slice(0, INIT.indexOf("inbox.onModuleInit") + 1);

const fail = (message: string) => () => {
	throw new Error(message);
};

beforeEach(() => {
	calls = [];
	effects = {};
});

describe("the runtime", () => {
	it("starts every service that has a start, those needing the others last, and stops them in reverse with the database last", async () => {
		const runtime = await startRuntime();
		expect(calls).toEqual([...INIT, ...BOOTSTRAP]);

		calls = [];
		await runtime.close();
		expect(calls).toEqual(STOP);
	});

	it("waits for each stop before the next one", async () => {
		const runtime = await startRuntime();
		calls = [];
		effects["dispatch.beforeApplicationShutdown"] = async () => {
			await new Promise((done) => setTimeout(done, 50));
			calls.push("dispatch is done");
		};
		await runtime.close();
		expect(calls.slice(calls.indexOf("dispatch is done"))).toEqual([
			"dispatch is done",
			...STOP.slice(STOP.indexOf("runtimeLifecycle.beforeApplicationShutdown")),
		]);
	});

	it("does nothing until it is started", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "setInterval"] });
		onTestFinished(() => void vi.useRealTimers());
		await buildRuntime();
		expect({ calls, timers: vi.getTimerCount() }).toEqual({ calls: [], timers: 0 });
	});

	it("a service that fails to start stops those already begun, the start fails with its error, and close names what would not stop", async () => {
		effects["inbox.onModuleInit"] = fail("no inbox");
		effects["dispatch.beforeApplicationShutdown"] = fail("dispatch stuck");
		const runtime = await buildRuntime();

		await expect(runtime.start()).rejects.toThrow(new Error("no inbox"));
		expect(calls).toEqual([...TO_INBOX, ...STOP_TO_INBOX]);
		expect(await runtime.close().catch(failureLines)).toEqual(["Shutdown failed: dispatch stuck"]);
		expect(calls).toEqual([...TO_INBOX, ...STOP_TO_INBOX]);
	});

	it("a database that fails to open starts nothing", async () => {
		effects["prisma.onModuleInit"] = fail("no database");

		await expect(startRuntime()).rejects.toThrow(new Error("no database"));
		expect(calls).toEqual([
			"prisma.onModuleInit",
			"http.close",
			"prisma.onApplicationShutdown",
		]);
	});

	it("a stop during the start lets the service that is starting finish, starts no other, and stops what began", async () => {
		const stopping = new AbortController();
		let finish = () => {};
		effects["inbox.onModuleInit"] = () =>
			new Promise<void>((done) => {
				finish = done;
			});
		const runtime = await buildRuntime();
		const start = runtime.start(stopping.signal);
		await vi.waitFor(() => expect(calls).toEqual(TO_INBOX));

		stopping.abort(new Error("stopped"));
		await new Promise((done) => setTimeout(done, 50));
		expect(calls).toEqual(TO_INBOX);
		finish();

		await expect(start).rejects.toThrow(new Error("stopped"));
		expect(calls).toEqual([...TO_INBOX, ...STOP_TO_INBOX]);
	});

	it("stops everything past a stop that fails, once however often it is asked, and names every failure", async () => {
		const runtime = await startRuntime();
		calls = [];
		effects["cron.onModuleDestroy"] = fail("cron stuck");
		effects["http.close"] = fail("port stuck");

		const closed = await Promise.allSettled([runtime.close(), runtime.close()]);
		expect(calls).toEqual(STOP);
		expect(closed.map((c) => c.status === "rejected" && failureLines(c.reason))).toEqual(
			Array(2).fill(["Shutdown failed: cron stuck", "Shutdown failed: port stuck"]),
		);
	});

	it("starts again after a stop, with services of its own", async () => {
		const first = await startRuntime();
		await first.close();
		calls = [];
		const second = await startRuntime();
		expect(second.services.dispatch).not.toBe(first.services.dispatch);
		await second.close();
		expect(calls).toEqual([...INIT, ...BOOTSTRAP, ...STOP]);
	});
});
