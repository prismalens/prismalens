// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Writing routes over real HTTP: a device paired to view and answer reads, answers and marks as
 * read; every other write needs the operate or the owner scope, whatever spelling the URL has.
 */
import { randomUUID } from "node:crypto";
import { request as httpRequest } from "node:http";
import { createPairingLink, DEVICE_SCOPES, prismaPairingStore, READ_SCOPE } from "../../src/host/auth/index.js";
import type { PendingAsk } from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 120_000 });

const pl = new ScenarioApp({ mcp: true });
let viewer = "";
let operator = "";
let thread = "";
let project = "";
let prId = "";

async function pairDevice(name: string, scopes: readonly string[]): Promise<string> {
	const link = await createPairingLink(prismaPairingStore(await pl.prisma()), {
		label: name,
		scopes: scopes as typeof DEVICE_SCOPES,
	});
	const res = await fetch(`${pl.url}/api/pairing/redeem`, {
		method: "POST",
		headers: { "content-type": "application/json", origin: pl.url },
		body: JSON.stringify({ token: link.token, name }),
	});
	const cookie = res.headers.getSetCookie().find((c) => c.startsWith("prismalens.device."));
	if (res.status !== 200 || !cookie) throw new Error(`pairing failed: ${res.status}`);
	return cookie.split(";")[0] ?? "";
}

type Call = [method: string, path: string, body?: unknown];

async function send(cookie: string, [method, path, body]: Call, headers: Record<string, string> = {}) {
	const form = body instanceof FormData;
	const res = await fetch(`${pl.url}/api${path}`, {
		method,
		headers: {
			...(form || body === undefined ? {} : { "content-type": "application/json" }),
			origin: pl.url,
			cookie,
			...headers,
		},
		...(body === undefined ? {} : { body: form ? body : JSON.stringify(body) }),
	});
	const text = await res.text();
	const json = text.startsWith("{") ? (JSON.parse(text) as { code?: string }) : {};
	return { status: res.status, code: json.code, text };
}

/** Every stored row but the paired devices' own, whose last-seen time each request moves. */
async function stored(): Promise<Record<string, string>> {
	// Imported here: the package reads the config, which boot() needs to find unread.
	const { Prisma } = await import("../../src/store/index.js");
	const db = await pl.prisma();
	const tables = await db.$queryRaw<{ name: string }[]>`
		SELECT name FROM sqlite_master
		WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'device_session'`;
	const out: Record<string, string> = {};
	for (const { name } of tables)
		out[name] = JSON.stringify(await db.$queryRaw(Prisma.raw(`SELECT * FROM "${name}"`)), (_, v) =>
			typeof v === "bigint" ? String(v) : v,
		);
	return out;
}

const file = () => {
	const body = new FormData();
	body.append("file", new File(["note"], "note.txt", { type: "text/plain" }));
	return body;
};
const PREFS = {
	mode: "off",
	events: { needsYou: false, finished: false, failed: false },
	when: "always",
};
const SCOPE = "new:home";
const draft = { version: 2, doc: { type: "doc", content: [{ type: "paragraph" }] }, text: "", draftKey: null, attachments: [], quotes: [], references: [], choice: {} };

/** Real requests, one group per part of the API. */
const groups: Record<string, () => Call[]> = {
	"a thread's menu": () => [
		["POST", `${threadPath(thread)}/pin`, { on: true }],
		["POST", `${threadPath(thread)}/archive`, { on: true }],
		["POST", `${threadPath(thread)}/title`, { title: "Renamed" }],
		["POST", `${threadPath(thread)}/settle`, { settled: true }],
		["PUT", `${threadPath(thread)}/auto-settle`, { mode: "never" }],
	],
	"a thread's runs": () => [
		["POST", "/threads", { subject: { kind: "none" }, text: "hello" }],
		["POST", `${threadPath(thread)}/messages`, { text: "go on" }],
		["POST", `${threadPath(thread)}/cancel`, {}],
	],
	"a thread's pull requests": () => [
		["POST", `${threadPath(thread)}/pull-requests`, { url: "https://github.com/acme/shop/pull/2" }],
		["DELETE", `${threadPath(thread)}/pull-requests/${prId}`],
		["POST", `${threadPath(thread)}/pull-requests/refresh`, {}],
		["POST", `${threadPath(thread)}/pr-subscriptions`, { prId }],
	],
	"uploaded files": () => [
		["POST", `${threadPath(thread)}/attachments`, file()],
		["POST", `/threads/drafts/${randomUUID()}/attachments`, file()],
	],
	"proposals and thread settings": () => [
		["POST", `${threadPath(thread)}/proposals/${randomUUID()}/dismiss`, {}],
		["PUT", "/threads/settings", {}],
	],
	"notification choices": () => [
		["PUT", "/attention/prefs", PREFS],
		["PUT", `${threadPath(thread)}/follow`, { follow: "mute" }],
	],
	"drafts and references": () => [
		["PUT", `/drafts/${SCOPE}`, { ...draft, baseRev: 0, generation: 0 }],
		["DELETE", `/drafts/${SCOPE}`],
		["POST", "/references/uses", { kind: "thread", id: thread }],
	],
	"agent settings": () => [
		["PATCH", "/settings/harness", { harness: "opencode" }],
		["POST", "/settings/harness/check", { id: "opencode" }],
		["POST", "/settings/harness/check-all", {}],
		["POST", "/settings/agent-instances", { harness: "opencode", label: "second" }],
		["POST", "/agents/updates/list", {}],
	],
	"app settings": () => [
		["PUT", "/settings/shortcuts", {}],
		["PUT", "/settings/telemetry", { enabled: true }],
		["PUT", "/usage/prices", { prices: [] }],
	],
	"git hosts and connections": () => [
		["PUT", "/sources/host-images", { enabled: false }],
		["POST", "/sources/test", {}],
		["POST", "/sources/connect", {}],
		["POST", `/integrations/connections/${randomUUID()}/test`, {}],
	],
	projects: () => [
		["PATCH", `/repositories/${project}`, { name: "renamed" }],
		["DELETE", `/repositories/${project}`],
		["PATCH", `/repositories/${project}/settings`, {}],
		["POST", "/projects/import/scan", {}],
	],
	"schedules, worktrees and the browser": () => [
		["POST", "/schedules", {}],
		["PUT", `/schedules/${randomUUID()}`, {}],
		["POST", `/schedules/${randomUUID()}/enabled`, { enabled: false }],
		["POST", `/schedules/${randomUUID()}/run`, {}],
		["DELETE", `/schedules/${randomUUID()}`],
		["PATCH", `/schedules/in-threads/${randomUUID()}/thread`, { threadId: randomUUID() }],
		["PATCH", `/schedules/in-threads/${randomUUID()}`, {}],
		["DELETE", `/schedules/in-threads/${randomUUID()}`],
		["POST", "/settings/run-workspace/clean", {}],
		["POST", "/browser/clear", {}],
	],
	"other devices and the terminal": () => [
		["POST", "/pairing/links", {}],
		["DELETE", `/pairing/devices/${randomUUID()}`],
		["POST", "/terminal/ticket", {}],
	],
};

beforeAll(async () => {
	await pl.boot();
	// OpenCode: Claude Code and Codex ask through their own question tool instead.
	await pl.api("/settings/harness", { method: "PATCH", body: { harness: "opencode" } });
	viewer = await pairDevice("tablet", [READ_SCOPE]);
	operator = await pairDevice("phone", DEVICE_SCOPES);
	project = (await pl.projectWithRepo("shop")).id;
	thread = await pl.startChat("fake-session:ask-user route access");
	await eventually(
		async () => (await pl.thread(thread)).status,
		(s) => s === "completed",
		"the turn ends",
		60_000,
	);
	prId = randomUUID();
	await (await pl.prisma()).pullRequest.create({
		data: {
			id: prId,
			threadId: thread,
			url: "https://github.com/acme/shop/pull/1",
			host: "github",
			repo: "acme/shop",
			number: 1,
			source: "user",
		},
	});
	// The run's own late writes are in before a test compares what is stored. The question's push
	// is settled by a job that runs every few seconds, so rows that stand still are not enough.
	let last = "";
	await eventually(
		async () => {
			const now = JSON.stringify(await stored());
			const same = now === last;
			last = now;
			const owed = await (await pl.prisma()).pushOutbox.count({ where: { deliveredAt: null } });
			return same && owed === 0;
		},
		(same) => same,
		"the stored rows to stop changing",
		30_000,
	);
}, 120_000);

afterAll(async () => {
	await pl.dispose();
});

describe("a device paired to view and answer", () => {
	it.each(Object.keys(groups))("is refused FORBIDDEN on %s, and nothing stored changes", async (name) => {
		const calls = groups[name]?.() ?? [];
		const before = await stored();
		const got: string[] = [];
		for (const call of calls) {
			const r = await send(viewer, call);
			got.push(`${call[0]} ${call[1]} ${r.status} ${r.code}`);
		}

		expect(got).toEqual(calls.map(([method, path]) => `${method} ${path} 403 FORBIDDEN`));
		expect(await stored()).toEqual(before);
	});

	it("is told the same true sentence for a rename, a draft and a start", async () => {
		const got = [
			await send(viewer, ["POST", `${threadPath(thread)}/title`, { title: "Checkout" }]),
			await send(viewer, ["PUT", "/drafts/new%3Ahome", {}]),
			await send(viewer, ["POST", "/threads", {}]),
		].map((r) => [r.status, (JSON.parse(r.text) as { message?: string }).message]);

		const told = [403, "This device can only view and answer."];
		expect(got).toEqual([told, told, told]);
	});

	it("is matched to the same level or not found when the URL is spelled another way, and nothing stored changes", async () => {
		const pin = `${threadPath(thread)}/pin`;
		const before = await stored();
		const on = { on: true };
		const got = [
			await send(viewer, ["POST", `${pin}/`, on]),
			await send(viewer, ["POST", pin.toUpperCase(), on]),
			await send(viewer, ["POST", `${pin}?on=true`, on]),
			await send(viewer, ["POST", pin.replace("/pin", "/%70in"), on]),
			await send(viewer, ["POST", pin.replace("/pin", "%2Fpin"), on]),
			await send(viewer, ["POST", pin.replace("/pin", "//pin"), on]),
		].map((r) => r.status);

		expect(got).toEqual([403, 403, 403, 404, 404, 404]);
		expect(await stored()).toEqual(before);
	});

	it("gets no other method from an override header or field, and HEAD takes the GET's level", async () => {
		const before = await stored();
		const override = { "x-http-method-override": "POST", "x-method-override": "POST", "x-http-method": "POST" };
		const pin = `${threadPath(thread)}/pin`;
		const got = [
			await send(viewer, ["GET", pin], override),
			await send(viewer, ["GET", `${pin}?_method=POST`]),
			await send(viewer, ["HEAD", pin]),
			await send(viewer, ["HEAD", "/settings/about/diagnostics"]),
			await send(viewer, ["HEAD", "/threads/feed"]),
		].map((r) => r.status);

		expect(got).toEqual([404, 404, 404, 403, 200]);
		expect(await stored()).toEqual(before);
	});

	it("is refused before the body is read", async () => {
		const status = await new Promise<number | undefined>((resolve, reject) => {
			const url = new URL(`${pl.url}/api${threadPath(thread)}/pin`);
			// The body is announced and never sent, so only an answer that did not wait for it arrives.
			const req = httpRequest(url, {
				method: "POST",
				headers: { "content-type": "application/json", "content-length": "11", origin: pl.url, cookie: viewer },
			});
			req.setTimeout(10_000, () => req.destroy(new Error("no answer before the body")));
			req.on("response", (res) => {
				resolve(res.statusCode);
				req.destroy();
			});
			req.on("error", reject);
			req.flushHeaders();
		});

		expect(status).toBe(403);
	});

	it("saves the person's reading choices, and is refused any other key", async () => {
		const kept = async () => JSON.parse((await send(viewer, ["GET", "/settings/person"])).text);
		// Pinned by name: a key added here is one that every paired device may change.
		const values = {
			"pl.detailsBox": '{"order":[],"hidden":["schedules"]}',
			"pl.panelWidth": "480",
			"pl.temporaryTabs": "off",
			"pl.transcriptView": "focus",
		};
		const { PERSON_SETTING_KEYS } = await import("@prismalens/wire");
		expect([...PERSON_SETTING_KEYS].sort()).toEqual(Object.keys(values));

		const saved = await send(viewer, ["PUT", "/settings/person", { values }]);
		expect([saved.status, await kept()]).toEqual([200, { values }]);
		const other = await send(viewer, ["PUT", "/settings/person", { values: { ...values, "probe.key": "1" } }]);
		expect([other.status, other.code, await kept()]).toEqual([400, "BAD_REQUEST", { values }]);
	});

	it("still reads, marks a thread as read and answers the agent's question", async () => {
		const asks = async () => {
			const r = await send(viewer, ["GET", "/threads/asks"]);
			return (JSON.parse(r.text) as { asks: { ask: PendingAsk; ended?: boolean }[] }).asks
				.filter((a) => a.ask.threadId === thread && !a.ended)
				.map((a) => a.ask);
		};
		const [ask] = await eventually(asks, (all) => all.length > 0, "the agent's question");
		const db = await pl.prisma();
		const seen = async () => (await db.thread.findUniqueOrThrow({ where: { id: thread } })).lastVisitedAt;
		await db.thread.update({ where: { id: thread }, data: { lastVisitedAt: null } });
		expect(await seen()).toBeNull();
		const visited = await send(viewer, ["POST", `${threadPath(thread)}/visit`, {}]);
		const lastVisitedAt = (await seen())?.toISOString();
		const answered = await send(viewer, [
			"POST",
			`${threadPath(thread)}/asks/${ask?.askId}`,
			{ answer: { kind: "question", answers: { q1: { options: ["o1"] } } } },
		]);

		expect([visited.status, JSON.parse(visited.text)]).toEqual([200, { lastVisitedAt }]);
		expect([answered.status, JSON.parse(answered.text)]).toEqual([200, { outcome: "answered" }]);
		expect(await asks()).toEqual([]);
	});

	it("reads what is always allowed and may change or end one, as it may answer the ask", async () => {
		const gone = `/allowances/${randomUUID()}`;
		const listed = await send(viewer, ["GET", "/allowances"]);
		const moved = await send(viewer, ["PATCH", gone, { everywhere: true }]);
		const removed = await send(viewer, ["DELETE", gone]);

		expect([listed.status, listed.text]).toEqual([200, "[]"]);
		expect([moved.status, moved.code]).toEqual([404, "NOT_FOUND"]);
		expect([removed.status, removed.text]).toEqual([200, "[]"]);
	});
});

describe("a device paired to operate", () => {
	it("still changes a thread, its files, the drafts and the settings that are not the owner's", async () => {
		const db = await pl.prisma();
		const read = async (path: string) => JSON.parse((await send(operator, ["GET", path])).text);
		const doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "from the phone" }] }] };
		const prices = [{ agent: "opencode", provider: null, model: "probe-model", perMillion: { input: 3, output: 7 } }];
		const calls: Call[] = [
			["POST", `${threadPath(thread)}/pin`, { on: true }],
			["POST", `${threadPath(thread)}/title`, { title: "Renamed on the phone" }],
			["PUT", `${threadPath(thread)}/follow`, { follow: "mute" }],
			["PUT", "/attention/prefs", PREFS],
			["PUT", `/drafts/${SCOPE}`, { ...draft, doc, text: "from the phone", baseRev: 0, generation: 0 }],
			["PUT", "/sources/host-images", { enabled: false }],
			["PUT", "/usage/prices", { prices }],
			["PATCH", `/repositories/${project}`, { name: "renamed" }],
			["DELETE", `${threadPath(thread)}/pull-requests/${prId}`],
		];
		const uploaded = await send(operator, ["POST", `${threadPath(thread)}/attachments`, file()]);
		const got: string[] = [];
		for (const call of calls) got.push(`${call[0]} ${call[1]} ${(await send(operator, call)).status}`);

		expect(got).toEqual(calls.map(([method, path]) => `${method} ${path} 200`));
		const row = await db.thread.findUniqueOrThrow({ where: { id: thread } });
		expect([row.title, row.pinnedAt !== null]).toEqual(["Renamed on the phone", true]);
		expect(await db.pullRequest.count({ where: { id: prId } })).toBe(0);
		expect(uploaded.status).toBe(200);
		const { id } = JSON.parse(uploaded.text) as { id: string };
		expect((await send(operator, ["GET", `${threadPath(thread)}/attachments/${id}`])).text).toBe("note");
		expect((await db.threadAttention.findUniqueOrThrow({ where: { threadId: thread } })).follow).toBe("mute");
		expect(await read("/attention/prefs")).toEqual(PREFS);
		expect(await read(`/drafts/${SCOPE}`)).toMatchObject({ doc, text: "from the phone" });
		expect(await read("/sources/host-images")).toEqual({ enabled: false });
		expect(await read("/usage/prices")).toEqual({ prices });
		expect((await db.repository.findUniqueOrThrow({ where: { id: project } })).fullName).toBe("renamed");
	});

	it("adds, changes, switches off and deletes a schedule", async () => {
		const db = await pl.prisma();
		const schedule = {
			name: "From the phone",
			repositoryId: null,
			brief: "Look at the queue",
			recurrence: { type: "cron", expr: "0 9 1 1 *", timezone: "UTC" },
			harness: "opencode",
			model: null,
			effort: null,
			missedPolicy: "run_once",
			catchUpMinutes: 60,
		};
		const made = await send(operator, ["POST", "/schedules", schedule]);
		const { id, revision } = JSON.parse(made.text) as { id: string; revision: number };
		const row = () => db.schedule.findUnique({ where: { id } });
		expect([made.status, (await row())?.name]).toEqual([200, "From the phone"]);

		const changed = await send(operator, ["PUT", `/schedules/${id}`, { revision, schedule: { ...schedule, name: "Renamed" } }]);
		expect([changed.status, (await row())?.name]).toEqual([200, "Renamed"]);
		const off = await send(operator, ["POST", `/schedules/${id}/enabled`, { enabled: false }]);
		expect([off.status, (await row())?.enabled]).toEqual([200, false]);
		const deleted = await send(operator, ["DELETE", `/schedules/${id}`]);
		expect([deleted.status, await row()]).toEqual([200, null]);
	});

	it("is refused FORBIDDEN on what is the owner's", async () => {
		const got = [
			await send(operator, ["PUT", "/settings/telemetry", { enabled: true }]),
			await send(operator, ["POST", "/pairing/links", {}]),
			await send(operator, ["POST", "/settings/update/install/cancel", {}]),
			await send(operator, ["POST", `/threads/${thread}/secrets/none`, {}]),
		].map((r) => [r.status, r.code]);

		expect(got).toEqual([
			[403, "FORBIDDEN"],
			[403, "FORBIDDEN"],
			[403, "FORBIDDEN"],
			[403, "FORBIDDEN"],
		]);
	});
});
