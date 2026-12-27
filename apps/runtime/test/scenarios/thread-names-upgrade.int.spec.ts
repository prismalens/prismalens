// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DEVICE_KEY_HEADER } from "@prismalens/wire";
import { hashToken } from "../../src/host/auth/index.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 60_000 });

/** The last migration a version with the old names had. */
const RENAMED = "20261227000000_thread_names";
const LATER = Date.now() + 86_400_000;

const pl = new ScenarioApp();
const waiting = randomUUID();
const quoted = randomUUID();
/** Each device's token and the scopes the old version stored for it. */
const DEVICES = {
	view: { token: "view-token", scopes: ["investigate:read"] },
	runs: { token: "runs-token", scopes: ["investigate:read", "investigate:operate"] },
	host: { token: "host-token", scopes: ["investigate:read", "investigate:operate", "admin:access"] },
};

/** A home the version before the rename left: paired devices and two jobs still waiting. */
beforeAll(async () => {
	const { resolveMigrationsDir, runMigrations } = await import("../../src/store/migrator/index.js");
	const source = resolveMigrationsDir();
	const old = join(pl.workspace, "old-migrations");
	mkdirSync(old);
	for (const name of readdirSync(source))
		if (!name.includes(".") && name < RENAMED) cpSync(join(source, name), join(old, name), { recursive: true });
	const { getConfig } = await import("../../src/host/config/index.js");
	const url = getConfig().PRISMALENS_DB_URL;
	if (!url.includes(pl.workspace)) throw new Error(`refusing to seed ${url}`);
	const { applied } = await runMigrations({ migrationsDir: old, log: () => {} });
	if (applied.includes(RENAMED)) throw new Error("the old home already has the rename");

	const { prisma } = await import("../../src/store/index.js");
	const run = (sql: string, ...values: unknown[]) => prisma.$executeRawUnsafe(sql, ...values);
	for (const [name, { token, scopes }] of Object.entries(DEVICES)) {
		await run(
			`INSERT INTO "pairing_link" ("id","tokenHash","label","scopes","expiresAt","usedAt") VALUES (?,?,?,?,?,?)`,
			`link-${name}`, `used-${name}`, name, JSON.stringify(scopes), LATER, 1,
		);
		await run(
			`INSERT INTO "device_session" ("id","tokenHash","name","scopes","pairingLinkId") VALUES (?,?,?,?,?)`,
			`device-${name}`, hashToken(token), name, JSON.stringify(scopes), `link-${name}`,
		);
	}
	const quote = { source: { threadId: quoted, kind: "report" }, text: "the pool ran dry" };
	for (const [id, chat] of [
		[waiting, { text: "upgrade-waiting" }],
		[quoted, { text: "upgrade-quoted", context: { quotes: [quote], addendum: "> the pool ran dry" } }],
	] as const) {
		await run(
			`INSERT INTO "threads" ("id","kind","status","title","liveTurn","triggerType","harness","accessLevel","updatedAt") VALUES (?,?,?,?,?,?,?,?,?)`,
			id, "report", "pending", "Waiting", "report", "manual", "claude-code", "auto", Date.now(),
		);
		await run(
			`INSERT INTO "jobs" ("id","threadId","payload","updatedAt") VALUES (?,?,?,?)`,
			`job-${id}`, id, JSON.stringify({ threadId: id, kind: "report", startedBy: "person", harness: "claude-code", chat }), Date.now(),
		);
	}
	// The jobs run as soon as the app is up, so the fake agent is allowed before it is.
	await run(
		`INSERT INTO "settings" ("id","key","value","type","category","updatedAt") VALUES (?,?,?,?,?,?)`,
		"harness", "HARNESS", JSON.stringify({ harness: "claude-code", ownAdapter: { "claude-code": true } }), "json", "ai", Date.now(),
	);
	await prisma.$disconnect();
	await pl.boot();
}, 120_000);

afterAll(async () => {
	await pl.dispose();
});

/** Sends as a device paired before keys existed, `key` being the one it asked for. */
const as = (device: keyof typeof DEVICES, method: string, path: string, body?: unknown, key?: string) => {
	const name = pl["device"]?.cookie.split("=")[0];
	return fetch(`${pl.url}/api${path}`, {
		method,
		headers: {
			"content-type": "application/json",
			origin: pl.url,
			cookie: `${name}=${DEVICES[device].token}`,
			...(key === undefined ? {} : { [DEVICE_KEY_HEADER]: key }),
		},
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
};

/** How many prompts the agent was sent that hold `marker`. */
function prompts(marker: string): number {
	const log = join(pl.fakeState, "prompts.jsonl");
	return existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((l) => l.includes(marker)).length : 0;
}

describe("A home from before threads were renamed, opened by this version", () => {
	it.each([
		["waiting", waiting, "upgrade-waiting"],
		["waiting with a quote from a report", quoted, "upgrade-quoted"],
	])("a job %s runs once and its thread completes", async (_what, id, marker) => {
		const thread = await eventually(
			() => pl.thread(id),
			(t) => !["pending", "running"].includes(t.status),
			"the waiting job to end",
			50_000,
		);
		expect(thread).toMatchObject({ status: "completed", error: null });
		expect(prompts(marker)).toBe(1);
	});

	it.each([
		["view", 200, 403, 403],
		["runs", 200, 200, 403],
		["host", 200, 200, 200],
	] as const)("the %s device asks for its key once, then reads threads (%i), starts one (%i) and lists devices (%i), as before", async (device, read, start, list) => {
		expect((await as(device, "GET", `/threads/${waiting}`)).status).toBe(read);
		const { deviceKey } = (await (await as(device, "POST", "/pairing/key")).json()) as { deviceKey: string };
		expect((await as(device, "POST", "/threads", { subject: { kind: "none" }, text: "hi", accessLevel: "auto" }, deviceKey)).status).toBe(start);
		expect((await as(device, "GET", "/pairing/devices", undefined, deviceKey)).status).toBe(list);
	});
});
