// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** How a sign-in ends: age, reuse, disconnecting, a restored database; and what is never written down. */
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ensureAppDataDir, getConfig } from "../../host/config/index.js";
import { prisma as database } from "../../store/index.js";
import { Logger } from "../../host/logger/index.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
	advance,
	allow,
	cleanUp,
	connectDatabase,
	endedFile,
	events,
	exchange,
	freeze,
	fresh,
	local,
	mcp,
	onlyClient,
	openSignIn,
	prisma,
	refresh,
	revoke,
	type Side,
	type SignedIn,
	signIn,
	start,
	statuses,
} from "./__fixtures__/outside-apps.js";
import { EndedSignIns } from "./ended-sign-ins.js";

vi.setConfig({ testTimeout: 60_000 });

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
let ports: { local: number; https: number };

beforeAll(connectDatabase);
afterAll(async () => {
	await prisma.$disconnect();
});
beforeEach(async () => {
	ports = await fresh();
});
afterEach(cleanUp);

const side = async () => local(await start(), ports);

/** Stops the running feature and starts another over the same database. */
async function restart(s: Side): Promise<Side> {
	await s.app.stop();
	return local(await start(), ports);
}

/** What the app's tokens do now: the call's status and the refresh's status and error. */
async function uses(s: Side, a: { clientId: string; access: string; refresh: string }) {
	const call = (await mcp(s, a.access)).status;
	const again = await refresh(s, a);
	return [call, again.status, again.json?.error ?? null];
}
const DEAD = [401, 400, "invalid_grant"];

const off = async () => {
	const c = await onlyClient();
	return [c.offAt !== null, c.offReason];
};

describe("age", () => {
	it("takes an access token for one hour", async () => {
		freeze();
		const s = await side();
		const { access } = await signIn(s);
		advance(HOUR - MINUTE);
		expect((await mcp(s, access)).status).toBe(200);
		advance(2 * MINUTE);
		expect((await mcp(s, access)).status).toBe(401);
	});

	it("keeps a sign-in used daily working past day 31", async () => {
		freeze();
		const s = await side();
		const first = await signIn(s);
		let token = first.refresh;
		const seen: number[] = [];
		for (let day = 1; day <= 35; day++) {
			advance(DAY);
			const reply = await refresh(s, { clientId: first.clientId, refresh: token });
			token = reply.json?.refresh_token ?? token;
			seen.push(reply.status, (await mcp(s, reply.json?.access_token ?? "none")).status);
		}
		expect(seen).toEqual(Array(70).fill(200));
	});

	it("ends a sign-in after 30 days without a call or a refresh, and not before", async () => {
		freeze();
		const s = await side();
		const idle = await signIn(s);
		const kept = await signIn(s);
		advance(30 * DAY - HOUR);
		expect((await refresh(s, kept)).status).toBe(200);
		advance(HOUR + MINUTE);
		expect(await uses(s, idle)).toEqual(DEAD);
	});

	it("marks an app unused for 30 days off with reason unused, and leaves a newer one", async () => {
		freeze();
		const s = await side();
		const connect = (signInId: string) =>
			s.app.clients.connect({
				id: null,
				claimedName: signInId,
				kind: "other",
				address: "local",
				limits: { scope: "view", level: "supervised", projects: null },
				signInId,
			});
		const old = await connect("old");
		advance(DAY);
		const young = await connect("young");
		advance(29 * DAY + MINUTE);
		await s.app.clients.turnOffUnused();
		const rows = await prisma.toolClient.findMany({ where: { id: { in: [old.id, young.id] } } });
		const by = new Map(rows.map((r) => [r.id, [r.offAt !== null, r.offReason]]));
		expect([by.get(old.id), by.get(young.id)]).toEqual([
			[true, "unused"],
			[false, null],
		]);
	});
});

describe("reuse", () => {
	const ended = async (s: Side, tokens: { clientId: string; access: string; refresh: string }) => {
		expect(await off()).toEqual([true, "token_reused"]);
		expect(await uses(s, tokens)).toEqual(DEAD);
	};

	it("ends the sign-in when a used code comes back", async () => {
		const s = await side();
		const a = await allow(s);
		const first = await exchange(s, a);
		expect(first.status).toBe(200);
		const again = await exchange(s, a);
		expect([again.status, again.json?.error]).toEqual([400, "invalid_grant"]);
		await ended(s, { clientId: a.clientId, access: first.json.access_token, refresh: first.json.refresh_token });
	});

	it("ends the sign-in, and every token of it, when a used refresh token comes back", async () => {
		const s = await side();
		const a = await signIn(s);
		const next = await refresh(s, a);
		expect(next.status).toBe(200);
		const again = await refresh(s, a);
		expect([again.status, again.json?.error]).toEqual([400, "invalid_grant"]);
		expect((await mcp(s, a.access)).status).toBe(401);
		await ended(s, {
			clientId: a.clientId,
			access: next.json.access_token,
			refresh: next.json.refresh_token,
		});
	});

	it("ends the sign-in when a code is collected twice at once", async () => {
		const s = await side();
		const a = await allow(s);
		const both = await Promise.all([exchange(s, a), exchange(s, a)]);
		const tokens = both.filter((r) => r.status === 200).map((r) => r.json.access_token as string);
		expect(both.map((r) => r.json?.error)).toContain("invalid_grant");
		expect(await off()).toEqual([true, "token_reused"]);
		expect(await statuses(s, tokens)).toEqual(tokens.map(() => 401));
	});

	it("ends the sign-in when a refresh token is used twice at once", async () => {
		const s = await side();
		const a = await signIn(s);
		const both = await Promise.all([refresh(s, a), refresh(s, a)]);
		const tokens = [a.access, ...both.filter((r) => r.status === 200).map((r) => r.json.access_token as string)];
		expect(both.map((r) => r.json?.error)).toContain("invalid_grant");
		expect(await off()).toEqual([true, "token_reused"]);
		expect(await statuses(s, tokens)).toEqual(tokens.map(() => 401));
	});
});

describe("disconnecting", () => {
	it.each(["access", "refresh"] as const)(
		"by the app, revoking its %s token, ends the sign-in as disconnected by the app",
		async (which) => {
			freeze();
			const s = await side();
			const a = await signIn(s);
			advance(1000);
			expect((await revoke(s, a.clientId, a[which])).status).toBe(200);
			expect(await off()).toEqual([true, "disconnected"]);
			expect(await events()).toEqual([
				{ by: "person", what: "connected", reason: null },
				{ by: "app", what: "disconnected", reason: "disconnected" },
			]);
			expect(await uses(s, a)).toEqual(DEAD);
		},
	);

	it("by the person kills every token at once, and after a restart", async () => {
		const s = await side();
		const a = await signIn(s);
		const second = await refresh(s, a);
		const tokens = [a.access, second.json.access_token as string];
		expect(await statuses(s, tokens)).toEqual([200, 200]);
		await s.app.clients.turnOff((await onlyClient()).id, "disconnected", "person");
		expect(await statuses(s, tokens)).toEqual([401, 401]);
		const after = await restart(s);
		expect(await statuses(after, tokens)).toEqual([401, 401]);
		expect((await refresh(after, { clientId: a.clientId, refresh: second.json.refresh_token })).json?.error).toBe(
			"invalid_grant",
		);
	});

	it("leaves no token working when it happens at the same moment as a refresh, 20 times over", async () => {
		freeze();
		const s = await side();
		let a: SignedIn = await signIn(s);
		const worked: string[] = [];
		for (let round = 0; round < 20; round++) {
			if (round > 0) {
				advance(61_000);
				a = await signIn(s, { clientId: a.clientId });
			}
			const { id } = await onlyClient();
			const turn = () => s.app.clients.turnOff(id, "disconnected", "person");
			const [, reply] =
				round % 2 === 0
					? await Promise.all([turn(), refresh(s, a)])
					: ((await Promise.all([refresh(s, a), turn()])).reverse() as [boolean, Awaited<ReturnType<typeof refresh>>]);
			const pairs = [{ access: a.access, refresh: a.refresh }];
			if (reply.status === 200) pairs.push({ access: reply.json.access_token, refresh: reply.json.refresh_token });
			for (const [i, pair] of pairs.entries()) {
				if ((await mcp(s, pair.access)).status === 200) worked.push(`round ${round} access ${i}`);
				if ((await refresh(s, { clientId: a.clientId, refresh: pair.refresh })).status === 200)
					worked.push(`round ${round} refresh ${i}`);
			}
			if ((await onlyClient()).offAt === null) worked.push(`round ${round} still on`);
		}
		expect(worked).toEqual([]);
	});
});

describe("a database put back from a backup", () => {
	const snapshot = async () => ({
		client: await onlyClient(),
		records: await database.toolClientRecord.findMany({}),
	});

	const restore = async (saved: Awaited<ReturnType<typeof snapshot>>) => {
		const { id, ...data } = saved.client;
		await prisma.toolClient.update({ where: { id }, data });
		await database.toolClientRecord.deleteMany({});
		for (const row of saved.records) await database.toolClientRecord.create({ data: row });
	};

	it("notes the sign-in a new one replaces, so a restored database can't bring it back", async () => {
		freeze();
		const s = await side();
		const a = await signIn(s);
		const saved = await snapshot();
		await signIn(s, { clientId: a.clientId });
		const file = JSON.parse(readFileSync(endedFile(), "utf8"));
		expect(file.ended).toEqual({
			[saved.client.signInId as string]: { at: Date.now(), reason: "disconnected" },
		});
	});

	it("does not bring a disconnected app back", async () => {
		freeze();
		const s = await side();
		const a = await signIn(s);
		const saved = await snapshot();
		await s.app.clients.turnOff(saved.client.id, "disconnected", "person");
		const file = JSON.parse(readFileSync(endedFile(), "utf8"));
		expect(file).toEqual({
			version: 1,
			ended: { [saved.client.signInId as string]: { at: Date.now(), reason: "disconnected" } },
		});
		await s.app.stop();
		await restore(saved);
		expect((await onlyClient()).offAt).toBeNull();
		const after = local(await start(), ports);
		expect(await off()).toEqual([true, "disconnected"]);
		expect(await uses(after, a)).toEqual(DEAD);
	});

	it.each([
		["corrupt", () => writeFileSync(endedFile(), "{not json")],
		["missing", () => rmSync(endedFile(), { force: true })],
	])("turns every app off as reset when the ended file is %s, and leaves a readable file", async (_how, spoil) => {
		const first = await start();
		const connect = (signInId: string) =>
			first.clients.connect({
				id: null,
				claimedName: signInId,
				kind: "other",
				address: "local",
				limits: { scope: "view", level: "supervised", projects: null },
				signInId,
			});
		await connect("one");
		await connect("two");
		await first.stop();
		spoil();
		await start();
		const rows = await prisma.toolClient.findMany({});
		expect(rows.map((r) => [r.offAt !== null, r.offReason])).toEqual([
			[true, "reset"],
			[true, "reset"],
		]);
		expect(JSON.parse(readFileSync(endedFile(), "utf8"))).toMatchObject({ version: 1 });
	});

	it("creates the ended file when it is missing and no app is connected", async () => {
		rmSync(endedFile(), { force: true });
		await start();
		expect(existsSync(endedFile())).toBe(true);
		expect(JSON.parse(readFileSync(endedFile(), "utf8"))).toEqual({ version: 1, ended: {} });
	});
});

describe("secrets", () => {
	const databaseBytes = () => {
		const file = getConfig().PRISMALENS_DB_URL.replace(/^file:/, "").replace(/\?.*$/, "");
		return Buffer.concat(
			["", "-wal", "-shm"]
				.map((suffix) => `${file}${suffix}`)
				.filter((path) => existsSync(path))
				.map((path) => readFileSync(path)),
		);
	};

	it("writes no code, token or cookie value to the records, the database files, the ended file or the log", async () => {
		const logged: string[] = [];
		const keep = (...parts: unknown[]) => {
			logged.push(parts.map(String).join(" "));
			return true;
		};
		const spies = [
			vi.spyOn(process.stdout, "write").mockImplementation(keep),
			vi.spyOn(process.stderr, "write").mockImplementation(keep),
			...(["log", "info", "warn", "error", "debug"] as const).map((m) =>
				vi.spyOn(console, m).mockImplementation(keep),
			),
		];
		const secrets: string[] = [];
		let records = "";
		let whileWaiting = Buffer.alloc(0);
		let secondRequest: string | null = null;
		let browsers = { first: 0, second: 0 };
		try {
			new Logger({ context: "secrets-test" }).error("capture-sentinel-4711");
			const s = await side();
			const a = await signIn(s);
			// The same browser, now holding a session, leaves a second request unanswered.
			secondRequest = (await openSignIn(s, a.browser, a.clientId)).uid;
			records = JSON.stringify(await database.toolClientRecord.findMany({}));
			whileWaiting = databaseBytes();
			const waiting = await allow(s);
			records += JSON.stringify(await database.toolClientRecord.findMany({}));
			await mcp(s, a.access);
			const next = await refresh(s, a);
			await refresh(s, a);
			await exchange(s, a);
			await mcp(s, a.access);
			await mcp(s, `${a.access}x`);
			await revoke(s, a.clientId, next.json.refresh_token);
			records += JSON.stringify(await database.toolClientRecord.findMany({}));
			secrets.push(
				a.code,
				a.access,
				a.refresh,
				next.json.access_token,
				next.json.refresh_token,
				waiting.code,
				...a.browser.seen,
				...waiting.browser.seen,
			);
			// A signed cookie's value alone is as good as the whole.
			for (const value of [...a.browser.seen, ...waiting.browser.seen]) {
				const [bare = ""] = value.split(".");
				if (bare !== value) secrets.push(bare);
			}
			browsers = { first: a.browser.seen.length, second: waiting.browser.seen.length };
			await new Promise((r) => setTimeout(r, 1000));
		} finally {
			for (const spy of spies) spy.mockRestore();
		}
		expect(secrets.filter((x) => !(typeof x === "string" && x.length >= 16))).toEqual([]);
		expect(secondRequest).toEqual(expect.any(String));
		expect([browsers.first > 0, browsers.second > 0]).toEqual([true, true]);

		const bytes = Buffer.concat([whileWaiting, databaseBytes()]);
		const logs = join(ensureAppDataDir(), "logs");
		const files = existsSync(logs) ? readdirSync(logs).map((f) => readFileSync(join(logs, f), "utf8")) : [];
		const output = [...logged, ...files].join("\n");
		const ended = readFileSync(endedFile(), "utf8");

		expect(bytes.includes("Claude Code")).toBe(true);
		expect(output).toContain("capture-sentinel-4711");
		expect(secrets.filter((x) => records.includes(x))).toEqual([]);
		expect(secrets.filter((x) => bytes.includes(x))).toEqual([]);
		expect(secrets.filter((x) => ended.includes(x))).toEqual([]);
		expect(secrets.filter((x) => output.includes(x))).toEqual([]);
	});
});

describe("the ended file", () => {
	const ids = async () => Object.keys((await new EndedSignIns().read()) ?? {}).sort();

	it("reads as no file until something is added, then holds the sign-in, when and why", async () => {
		freeze();
		const ended = new EndedSignIns();
		expect(await ended.read()).toBeNull();
		await ended.add("s1", "unused");
		expect(await ended.read()).toEqual({ s1: { at: Date.now(), reason: "unused" } });
		expect(JSON.parse(readFileSync(endedFile(), "utf8"))).toEqual({
			version: 1,
			ended: { s1: { at: Date.now(), reason: "unused" } },
		});
	});

	it("keeps both of two added at once", async () => {
		const ended = new EndedSignIns();
		await Promise.all([ended.add("a", "disconnected"), ended.add("b", "token_reused")]);
		expect(await ids()).toEqual(["a", "b"]);
	});

	it("drops entries older than 31 days when it writes", async () => {
		freeze();
		const ended = new EndedSignIns();
		await ended.add("old", "disconnected");
		advance(2 * DAY);
		await ended.add("younger", "disconnected");
		advance(29 * DAY + MINUTE);
		await ended.add("new", "disconnected");
		expect(await ids()).toEqual(["new", "younger"]);
	});

	it("rejects reading and adding on a file it cannot read, and leaves that file as it is", async () => {
		writeFileSync(endedFile(), "{not json");
		const ended = new EndedSignIns();
		await expect(ended.read()).rejects.toThrow();
		await expect(ended.add("a", "disconnected")).rejects.toThrow();
		expect(readFileSync(endedFile(), "utf8")).toBe("{not json");
	});
});
