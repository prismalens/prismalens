// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The order the real services start and stop in. Each one's lifetime here only records its turns. */
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { Lifetime } from "../host/lifetime.js";
import type { Services } from "./wiring/services.js";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

let calls: string[] = [];
/** What a turn does besides being recorded, by its line. */
let effects: Record<string, () => unknown> = {};

vi.mock("./wiring/services.js", async (original) => {
	const real = await original<typeof import("./wiring/services.js")>();
	const { between } = await import("../host/lifetime.js");
	const record = (call: string) => async () => {
		calls.push(call);
		await effects[call]?.();
	};
	return {
		buildServices(http: Services["http"]) {
			const services = real.buildServices(http);
			for (const [name, service] of Object.entries(services as object) as [string, Record<string, Lifetime>][])
				for (const [key, as] of [
					["lifetime", name],
					["checksEnd", `${name} checks`],
				])
					if (service[key]) {
						const value = between(record(`${as} starts`), record(`${as} stops`));
						Object.defineProperty(service, key, { value });
					}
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

const ORDER = [
	"prisma",
	"threadRuns",
	"outsideApps",
	"toolServers",
	"terminal",
	"http",
	"runtimeLifecycle",
	"streamRelay",
	"harness checks",
	"harnessRefresh checks",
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
	"repositories",
	"cron",
	"remoteBranches",
	"pullRequests",
	"threadLifecycle",
	"prSubscriptions",
	"treeGateway",
	"threadTools",
	"previews",
	"telemetry",
	"harness",
	"harnessRefresh",
	"drafts",
	"schedules",
	"proposals",
	"threadTree",
	"desktopBrowser",
	"browser",
	"push",
	"attention",
];
const starts = (names: string[]) => names.map((name) => `${name} starts`);
const stops = (names: string[]) => names.toReversed().map((name) => `${name} stops`);
const START = starts(ORDER);
const STOP = stops(ORDER);
const BEFORE_INBOX = ORDER.slice(0, ORDER.indexOf("inbox"));
const TO_INBOX = starts([...BEFORE_INBOX, "inbox"]);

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
		expect(calls).toEqual(START);

		calls = [];
		await runtime.close();
		expect(calls).toEqual(STOP);
	});

	it("waits for each stop before the next one", async () => {
		const runtime = await startRuntime();
		calls = [];
		effects["dispatch stops"] = async () => {
			await new Promise((done) => setTimeout(done, 50));
			calls.push("dispatch is done");
		};
		await runtime.close();
		expect(calls.slice(calls.indexOf("dispatch is done"))).toEqual([
			"dispatch is done",
			...STOP.slice(STOP.indexOf("harnessRefresh checks stops")),
		]);
	});

	it("does nothing until it is started", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "setInterval"] });
		onTestFinished(() => void vi.useRealTimers());
		await buildRuntime();
		expect({ calls, timers: vi.getTimerCount() }).toEqual({ calls: [], timers: 0 });
	});

	it("a service that fails to start stops those already begun, the start fails with its error, and close names what would not stop", async () => {
		effects["inbox starts"] = fail("no inbox");
		effects["dispatch stops"] = fail("dispatch stuck");
		const runtime = await buildRuntime();

		await expect(runtime.start()).rejects.toThrow(new Error("no inbox"));
		expect(calls).toEqual([...TO_INBOX, ...stops(BEFORE_INBOX)]);
		expect(await runtime.close().catch(failureLines)).toEqual(["Shutdown failed: dispatch stuck"]);
		expect(calls).toEqual([...TO_INBOX, ...stops(BEFORE_INBOX)]);
	});

	it("a database that fails to open starts nothing", async () => {
		effects["prisma starts"] = fail("no database");

		await expect(startRuntime()).rejects.toThrow(new Error("no database"));
		expect(calls).toEqual(["prisma starts"]);
	});

	it("a stop during the start lets the service that is starting finish, starts no other, and stops what began", async () => {
		let finish = () => {};
		effects["inbox starts"] = () =>
			new Promise<void>((done) => {
				finish = done;
			});
		const runtime = await buildRuntime();
		const start = runtime.start();
		await vi.waitFor(() => expect(calls).toEqual(TO_INBOX));

		const closed = runtime.close();
		await new Promise((done) => setTimeout(done, 50));
		expect(calls).toEqual(TO_INBOX);
		finish();

		await expect(start).rejects.toThrow(new Error("Stopped before it had started"));
		await closed;
		expect(calls).toEqual([...TO_INBOX, ...stops([...BEFORE_INBOX, "inbox"])]);
	});

	it("stops everything past a stop that fails, once however often it is asked, and names every failure", async () => {
		const runtime = await startRuntime();
		calls = [];
		effects["cron stops"] = fail("cron stuck");
		effects["http stops"] = fail("port stuck");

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
		expect(calls).toEqual([...START, ...STOP]);
	});
});
