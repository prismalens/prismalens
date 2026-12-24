// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Connected apps over a temp SQLite database, with a faked clock. */
import { prisma as database } from "@prismalens/database";
import { resolveMigrationsDir, runMigrations } from "@prismalens/database/migrator";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import {
	cleanName,
	record,
	type ToolClientEventInput,
	type ToolClientLimits,
	ToolClientsService,
} from "./tool-clients.service.js";

vi.setConfig({ testTimeout: 15_000 });

const DAY = 86_400_000;
const NOW = new Date("2026-06-01T10:05:00.000Z");
const OK = { ok: true };
const no = (code: string) => ({ ok: false, code });
const UNPROCESSABLE = { code: "UNPROCESSABLE_CONTENT" };

const prisma = new PrismaService();
const service = new ToolClientsService(prisma);

beforeAll(async () => {
	await runMigrations({ migrationsDir: resolveMigrationsDir(), log: () => {} });
	await prisma.$connect();
});

afterAll(async () => {
	await prisma.$disconnect();
});

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ["Date"], now: NOW });
	await prisma.toolClient.deleteMany({});
	await prisma.investigation.deleteMany({});
	await prisma.repository.deleteMany({});
});

afterEach(() => {
	vi.useRealTimers();
});

const limits = (over: Partial<ToolClientLimits> = {}): ToolClientLimits => ({
	scope: "work",
	level: "auto",
	projects: null,
	...over,
});

const connect = (over: Partial<Parameters<ToolClientsService["connect"]>[0]> = {}) =>
	service.connect({
		id: null,
		claimedName: "Claude Code",
		kind: "claude-code",
		address: "local",
		limits: limits(),
		signInId: "s1",
		...over,
	});

const project = async (name: string, removedAt: Date | null = null) =>
	(await prisma.repository.create({ data: { fullName: `org/${name}`, url: `/${name}`, removedAt } })).id;

const thread = async (toolClientId: string | null = null) =>
	(await prisma.investigation.create({ data: { toolClientId } })).id;

const row = (id: string) => prisma.toolClient.findUniqueOrThrow({ where: { id } });

const events = async (toolClientId?: string) =>
	(
		await prisma.toolClientEvent.findMany({
			where: toolClientId ? { toolClientId } : {},
			orderBy: [{ at: "asc" }, { what: "asc" }],
		})
	).map(({ by, what, reason, threadId }) => ({ by, what, reason, threadId }));

const event = (by: string, what: string, reason: string | null = null, threadId: string | null = null) => ({
	by,
	what,
	reason,
	threadId,
});

const addRecord = (hash: string, toolClientId: string | null, signInId: string | null) =>
	database.toolClientRecord.create({
		data: { address: "local", kind: "AccessToken", hash, toolClientId, signInId, payload: "{}" },
	});

const hashes = async () =>
	(await database.toolClientRecord.findMany({ orderBy: { hash: "asc" } })).map((r) => r.hash);

const read = (id: string, signInId = "s1") =>
	service.check(id, signInId, "read", { projectId: null, level: null });

describe("cleanName", () => {
	it("keeps a plain name", () => {
		expect(cleanName("Claude Code")).toBe("Claude Code");
	});

	it.each(["\n", "\r\n", "\u2028", "\t"])("puts words split by %j on one line", (gap) => {
		expect(cleanName(`Claude${gap}Code`)).toBe("Claude Code");
	});

	it.each([
		"\u0000",
		"\u0007",
		"\u001b",
		"\u009f",
		"\u061c",
		"\u200b",
		"\u200e",
		"\u200f",
		"\u202a",
		"\u202e",
		"\u2060",
		"\u2066",
		"\u2069",
		"\ufeff",
	])("drops the character %j, at the ends and beside a space", (gone) => {
		expect(cleanName(`${gone}Claude${gone} Code${gone}`)).toBe("Claude Code");
	});

	it.each(["\u200b", "\u200e", "\u202e", "\u2066", "\ufeff"])("drops %j between two words", (gone) => {
		expect(cleanName(`Claude${gone}Code`)).toBe("ClaudeCode");
	});

	it("keeps 40 UTF-16 units and no more", () => {
		expect(cleanName("a".repeat(40))).toBe("a".repeat(40));
		expect(cleanName("a".repeat(41))).toBe("a".repeat(40));
	});

	it.each([
		["a surrogate pair", "\u{1F600}"],
		["a flag", "\u{1F1EE}\u{1F1F3}"],
		["an accented letter in two code points", "q\u0301"],
	])("never cuts inside %s", (_what, seen) => {
		const fits = "a".repeat(40 - seen.length);
		expect(cleanName(fits + seen)).toBe(fits + seen);
		expect(cleanName(`${fits}a${seen}`)).toBe(`${fits}a`);
	});

	it.each(["", "   ", "\n\t", "\u200b\u202e\u0000"])("names %j Unnamed app", (raw) => {
		expect(cleanName(raw)).toBe("Unnamed app");
	});
});

describe("connect", () => {
	it("names a new app by its cleaned claim and leaves one connected event by the person", async () => {
		const made = await connect({ claimedName: "\u202eClaude Code\u200b", address: "https" });
		expect(await row(made.id)).toMatchObject({
			name: "Claude Code",
			claimedName: "Claude Code",
			kind: "claude-code",
			address: "https",
			scope: "work",
			level: "auto",
			projects: null,
			signInId: "s1",
			allowedAt: NOW,
			lastUsedAt: null,
			offAt: null,
			offReason: null,
			removedAt: null,
		});
		expect(await events()).toEqual([event("person", "connected")]);
	});

	it("takes the same row over, keeping the person's name and creation time, and turns it on and shows it", async () => {
		const first = await connect();
		await service.rename(first.id, "My laptop");
		await service.turnOff(first.id, "disconnected", "person");
		await service.setRemoved(first.id, true);
		await prisma.toolClient.update({ where: { id: first.id }, data: { lastUsedAt: NOW } });
		const later = new Date(NOW.getTime() + DAY);
		vi.setSystemTime(later);
		const again = await connect({
			id: first.id,
			claimedName: "Codex",
			address: "https",
			limits: limits({ scope: "view", level: "supervised", projects: [] }),
			signInId: "s2",
		});
		expect(again.id).toBe(first.id);
		expect(await prisma.toolClient.count()).toBe(1);
		expect(await row(first.id)).toMatchObject({
			name: "My laptop",
			claimedName: "Codex",
			createdAt: first.createdAt,
			address: "https",
			scope: "view",
			level: "supervised",
			projects: "[]",
			signInId: "s2",
			allowedAt: later,
			lastUsedAt: null,
			offAt: null,
			offReason: null,
			removedAt: null,
		});
		expect((await events()).filter((e) => e.what === "connected")).toEqual([
			event("person", "connected"),
			event("person", "connected"),
		]);
	});

	it("deletes the records of earlier sign-ins and keeps the new one's, the registration and other apps'", async () => {
		const app = await connect();
		const other = await connect({ signInId: "o1" });
		await addRecord("old-1", app.id, "s1");
		await addRecord("older", app.id, "s0");
		await addRecord("new", app.id, "s2");
		await addRecord("registration", app.id, null);
		await addRecord("theirs", other.id, "o1");
		await connect({ id: app.id, signInId: "s2" });
		expect(await hashes()).toEqual(["new", "registration", "theirs"]);
	});

	it.each([
		["gone", async () => "no-such-project"],
		["removed", () => project("removed", NOW)],
	])("refuses a %s project and leaves no row and no event", async (_how, make) => {
		const bad = await make();
		await expect(connect({ limits: limits({ projects: [await project("kept"), bad] }) })).rejects.toMatchObject(
			UNPROCESSABLE,
		);
		expect(await prisma.toolClient.count()).toBe(0);
		expect(await events()).toEqual([]);
	});

	it.each([
		["gone", async () => "no-such-project"],
		["removed", () => project("removed", NOW)],
	])("changes nothing of an existing app when a project is %s", async (_how, make) => {
		const app = await connect();
		await addRecord("old", app.id, "s1");
		const before = await row(app.id);
		const bad = await make();
		await expect(
			connect({ id: app.id, claimedName: "Codex", signInId: "s2", limits: limits({ projects: [bad] }) }),
		).rejects.toMatchObject(UNPROCESSABLE);
		expect(await row(app.id)).toEqual(before);
		expect(await hashes()).toEqual(["old"]);
		expect(await events()).toEqual([event("person", "connected")]);
	});
});

describe("setLimits and rename", () => {
	it("keeps null projects and an empty list apart after a round trip", async () => {
		const app = await connect({ limits: limits({ projects: [] }) });
		expect((await row(app.id)).projects).toBe("[]");
		expect(await read(app.id)).toEqual(no("not_found"));
		await service.setLimits(app.id, limits({ projects: null }));
		expect((await row(app.id)).projects).toBeNull();
		expect(await read(app.id)).toEqual(OK);
		await service.setLimits(app.id, limits({ projects: [] }));
		expect((await row(app.id)).projects).toBe("[]");
	});

	it("stores a repeated project id once, and the new scope and level", async () => {
		const a = await project("a");
		const b = await project("b");
		const app = await connect();
		await service.setLimits(app.id, limits({ scope: "view", level: "supervised", projects: [a, b, a] }));
		const stored = await row(app.id);
		expect([stored.scope, stored.level]).toEqual(["view", "supervised"]);
		expect((JSON.parse(stored.projects as string) as string[]).sort()).toEqual([a, b].sort());
	});

	it("stores a repeated project id once when connecting", async () => {
		const a = await project("a");
		const app = await connect({ limits: limits({ projects: [a, a] }) });
		expect((await row(app.id)).projects).toBe(JSON.stringify([a]));
	});

	it("leaves one limits_changed event by the person", async () => {
		const app = await connect();
		vi.setSystemTime(NOW.getTime() + 1);
		await service.setLimits(app.id, limits({ level: "supervised" }));
		expect(await events()).toEqual([event("person", "connected"), event("person", "limits_changed")]);
	});

	it.each([
		["gone", async () => "no-such-project"],
		["removed", () => project("removed", NOW)],
	])("refuses a %s project and changes nothing", async (_how, make) => {
		const app = await connect();
		const before = await row(app.id);
		const bad = await make();
		await expect(service.setLimits(app.id, limits({ scope: "view", projects: [bad] }))).rejects.toMatchObject(
			UNPROCESSABLE,
		);
		expect(await row(app.id)).toEqual(before);
		expect(await events()).toEqual([event("person", "connected")]);
	});

	it("renames without leaving an event", async () => {
		const app = await connect();
		await service.rename(app.id, "My laptop");
		expect(await row(app.id)).toMatchObject({ name: "My laptop", claimedName: "Claude Code" });
		expect(await events()).toEqual([event("person", "connected")]);
	});
});

describe("turnOff", () => {
	it.each([
		["disconnected", "person"],
		["unused", "prismalens"],
		["token_reused", "prismalens"],
		["reset", "person"],
	] as const)("turns it off as %s by %s and ends its sign-in", async (reason, by) => {
		const app = await connect();
		const other = await connect({ signInId: "o1" });
		await addRecord("mine", app.id, "s1");
		await addRecord("registration", app.id, null);
		await addRecord("theirs", other.id, "o1");
		vi.setSystemTime(NOW.getTime() + 1);
		expect(await service.turnOff(app.id, reason, by)).toBe(true);
		expect(await row(app.id)).toMatchObject({
			offAt: new Date(NOW.getTime() + 1),
			offReason: reason,
			signInId: null,
		});
		expect(await hashes()).toEqual(["registration", "theirs"]);
		expect(await events(app.id)).toEqual([event("person", "connected"), event(by, "disconnected", reason)]);
		expect((await row(other.id)).signInId).toBe("o1");
	});

	it("answers false the second time, keeping the first reason and time, with no second event", async () => {
		const app = await connect();
		vi.setSystemTime(NOW.getTime() + 1);
		expect(await service.turnOff(app.id, "unused", "prismalens")).toBe(true);
		vi.setSystemTime(NOW.getTime() + DAY);
		expect(await service.turnOff(app.id, "disconnected", "person")).toBe(false);
		expect(await row(app.id)).toMatchObject({ offAt: new Date(NOW.getTime() + 1), offReason: "unused" });
		expect(await events()).toEqual([event("person", "connected"), event("prismalens", "disconnected", "unused")]);
	});

	it("answers true to exactly one of two at once", async () => {
		const app = await connect();
		const answers = await Promise.all([
			service.turnOff(app.id, "disconnected", "person"),
			service.turnOff(app.id, "disconnected", "person"),
		]);
		expect(answers.sort()).toEqual([false, true]);
		expect((await events()).filter((e) => e.what === "disconnected")).toEqual([
			event("person", "disconnected", "disconnected"),
		]);
	});

	it("refuses the old sign-in as off, after a new connect too, where the new one passes", async () => {
		const app = await connect();
		expect(await read(app.id)).toEqual(OK);
		await service.turnOff(app.id, "disconnected", "person");
		expect(await read(app.id)).toEqual(no("off"));
		await connect({ id: app.id, signInId: "s2" });
		expect(await read(app.id, "s1")).toEqual(no("off"));
		expect(await read(app.id, "s2")).toEqual(OK);
	});
});

describe("setRemoved", () => {
	it("leaves a connected app, and an id that is not there, alone", async () => {
		const app = await connect();
		expect(await service.setRemoved(app.id, true)).toBe(false);
		expect((await row(app.id)).removedAt).toBeNull();
		expect(await service.setRemoved("no-such-app", true)).toBe(false);
	});

	it("hides an app that is off and shows it again, its threads still its own", async () => {
		const app = await connect();
		const t = await thread(app.id);
		await service.turnOff(app.id, "disconnected", "person");
		expect(await service.setRemoved(app.id, true)).toBe(true);
		expect((await row(app.id)).removedAt).toEqual(NOW);
		const kept = () => prisma.investigation.findUniqueOrThrow({ where: { id: t } });
		expect((await kept()).toolClientId).toBe(app.id);
		expect(await service.setRemoved(app.id, false)).toBe(true);
		expect((await row(app.id)).removedAt).toBeNull();
		expect((await kept()).toolClientId).toBe(app.id);
	});
});

describe("check", () => {
	const at = (projectId: string | null) => ({ projectId, level: "auto" as const });

	it("reads the grant as it is now, and leaves no event when it passes", async () => {
		const app = await connect();
		const t = await thread();
		expect(await service.check(app.id, "s1", "send", at(null), t)).toEqual(OK);
		expect(await events()).toEqual([event("person", "connected")]);
		await service.setLimits(app.id, limits({ level: "supervised" }));
		expect(await service.check(app.id, "s1", "send", at(null), t)).toEqual(no("above_level"));
	});

	it.each([
		["view_only", limits({ scope: "view" })],
		["above_level", limits({ level: "supervised" })],
	])("leaves one denied event by the app for %s, naming the thread", async (code, held) => {
		const app = await connect({ limits: held });
		const t = await thread();
		vi.setSystemTime(NOW.getTime() + 1);
		expect(await service.check(app.id, "s1", "send", at(null), t)).toEqual(no(code));
		expect(await events()).toEqual([event("person", "connected"), event("app", "denied", code, t)]);
	});

	it("leaves a denied event for off, naming the thread", async () => {
		const app = await connect();
		const t = await thread();
		vi.setSystemTime(NOW.getTime() + 1);
		expect(await service.check(app.id, "s0", "send", at(null), t)).toEqual(no("off"));
		expect(await events()).toEqual([event("person", "connected"), event("app", "denied", "off", t)]);
	});

	it("names no thread in the denied event for not_found", async () => {
		const app = await connect({ limits: limits({ projects: [] }) });
		const t = await thread();
		vi.setSystemTime(NOW.getTime() + 1);
		expect(await service.check(app.id, "s1", "read", at(null), t)).toEqual(no("not_found"));
		expect(await events()).toEqual([event("person", "connected"), event("app", "denied", "not_found")]);
	});

	it("answers off for an unknown id", async () => {
		expect(await service.check("no-such-app", "s1", "read", null)).toEqual(no("off"));
		expect(await events()).toEqual([]);
	});
});

describe("record", () => {
	const write = (id: string, input: ToolClientEventInput, at = NOW) =>
		prisma.$transaction((tx) => record(tx, id, input, at));

	/** An app with an empty record. */
	const app = async (signInId = "s1") => {
		const made = await connect({ signInId });
		await prisma.toolClientEvent.deleteMany({ where: { toolClientId: made.id } });
		return made.id;
	};

	const rows = async (toolClientId: string) =>
		(await prisma.toolClientEvent.findMany({ where: { toolClientId }, orderBy: { at: "asc" } })).map(
			({ what, reason, threadId, count, at }) => ({ what, reason, threadId, count, at: at.toISOString() }),
		);

	const line = (what: string, count: number, at: string, threadId: string | null, reason: string | null = null) => ({
		what,
		reason,
		threadId,
		count,
		at: `2026-06-01T${at}.000Z`,
	});
	const time = (hms: string) => new Date(`2026-06-01T${hms}Z`);

	it.each([
		[{ what: "read" }, "read", null],
		[{ what: "denied", reason: "view_only" }, "denied", "view_only"],
	] as const)("counts equal %j of one clock hour in one row, at the latest", async (input, what, reason) => {
		const id = await app();
		const t = await thread();
		for (const at of ["10:00:00", "10:30:00", "10:59:59"])
			await write(id, { by: "app", threadId: t, ...input }, time(at));
		expect(await rows(id)).toEqual([line(what, 3, "10:59:59", t, reason)]);
	});

	it("starts another row for another thread, and for the next clock hour", async () => {
		const id = await app();
		const a = await thread();
		const b = await thread();
		await write(id, { by: "app", what: "read", threadId: a }, time("10:59:00"));
		await write(id, { by: "app", what: "read", threadId: b }, time("10:59:30"));
		await write(id, { by: "app", what: "read", threadId: a }, time("11:00:00"));
		expect(await rows(id)).toEqual([
			line("read", 1, "10:59:00", a),
			line("read", 1, "10:59:30", b),
			line("read", 1, "11:00:00", a),
		]);
	});

	it("starts another row for another refusal reason", async () => {
		const id = await app();
		const t = await thread();
		await write(id, { by: "app", what: "denied", reason: "view_only", threadId: t }, time("10:01:00"));
		await write(id, { by: "app", what: "denied", reason: "above_level", threadId: t }, time("10:02:00"));
		expect(await rows(id)).toEqual([
			line("denied", 1, "10:01:00", t, "view_only"),
			line("denied", 1, "10:02:00", t, "above_level"),
		]);
	});

	it("keeps each app's own row", async () => {
		const one = await app();
		const two = await app("o1");
		await write(one, { by: "app", what: "read" }, time("10:01:00"));
		await write(two, { by: "app", what: "read" }, time("10:02:00"));
		expect([await rows(one), await rows(two)]).toEqual([
			[line("read", 1, "10:01:00", null)],
			[line("read", 1, "10:02:00", null)],
		]);
	});

	it.each(["started", "sent", "stopped", "organized"] as const)("never merges %s", async (what) => {
		const id = await app();
		const t = await thread();
		await write(id, { by: "app", what, threadId: t }, time("10:01:00"));
		await write(id, { by: "app", what, threadId: t }, time("10:02:00"));
		expect(await rows(id)).toEqual([line(what, 1, "10:01:00", t), line(what, 1, "10:02:00", t)]);
	});

	it("counts two written at once as 2", async () => {
		const id = await app();
		await Promise.all([write(id, { by: "app", what: "read" }), write(id, { by: "app", what: "read" })]);
		expect(await rows(id)).toEqual([line("read", 2, "10:05:00", null)]);
	});
});

describe("pruneEvents", () => {
	const app = async (signInId = "s1") => {
		const made = await connect({ signInId });
		await prisma.toolClientEvent.deleteMany({ where: { toolClientId: made.id } });
		return made.id;
	};
	const insert = (toolClientId: string, ids: string[], at: (i: number) => number) =>
		prisma.toolClientEvent.createMany({
			data: ids.map((id, i) => ({ id, toolClientId, at: new Date(at(i)), by: "app", what: "sent" })),
		});
	const left = async (toolClientId: string) =>
		(await prisma.toolClientEvent.findMany({ where: { toolClientId }, orderBy: { at: "asc" } })).map((e) => e.id);

	it("drops what is older than 90 days and keeps what is exactly 90 days old", async () => {
		const id = await app();
		const edge = NOW.getTime() - 90 * DAY;
		await insert(id, ["past", "edge", "fresh"], (i) => [edge - 1, edge, NOW.getTime()][i] as number);
		await service.pruneEvents();
		expect(await left(id)).toEqual(["edge", "fresh"]);
	});

	it("keeps the newest 5,000 of one app and all of another's", async () => {
		const busy = await app();
		const quiet = await app("o1");
		const ids = Array.from({ length: 5_003 }, (_, i) => `e${String(i).padStart(4, "0")}`);
		await insert(busy, ids, (i) => NOW.getTime() - 10_000 + i);
		await insert(quiet, ["q1", "q2"], (i) => NOW.getTime() - DAY + i);
		await service.pruneEvents();
		expect(await left(busy)).toEqual(ids.slice(3));
		expect(await left(quiet)).toEqual(["q1", "q2"]);
	});
});
