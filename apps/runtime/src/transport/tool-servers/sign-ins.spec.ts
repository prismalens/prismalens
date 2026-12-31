// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type NewSignIn, SignIns, type SettingRows } from "./sign-ins.js";

const LINEAR = { id: "srv-1", hash: "h1" };

/** The settings table, whose copy stands in for a backup. */
function table() {
	let rows = new Map<string, { key: string; value: string }>();
	const setting: SettingRows = {
		findUnique: async ({ where }) => rows.get(where.key) ?? null,
		findMany: async ({ where }) => [...rows.values()].filter((r) => r.key.startsWith(where.key.startsWith)),
		upsert: async ({ where, create }) => void rows.set(where.key, { key: where.key, value: create.value }),
		deleteMany: async ({ where }) => void rows.delete(where.key),
	};
	return {
		setting,
		keys: () => [...rows.keys()],
		copy: () => new Map(rows),
		restore: (from: Map<string, { key: string; value: string }>) => {
			rows = new Map(from);
		},
	};
}
const seal = {
	encryptToBase64: (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64"),
	decryptFromBase64: <T>(v: string) => JSON.parse(Buffer.from(v, "base64").toString()) as T,
};
const tokens = (n: string, refresh = true): NewSignIn => ({
	client: { client_id: "c" },
	service: { url: "https://auth.example", resource: null },
	scope: "read",
	tokens: { access_token: `access-${n}`, token_type: "Bearer", ...(refresh ? { refresh_token: `refresh-${n}` } : {}) },
	expiresAt: null,
});

let dir: string;
let file: string;
let db: ReturnType<typeof table>;
let store: SignIns;
const open = () => new SignIns({ setting: db.setting }, seal, file);
const access = async (s = store, server = LINEAR) => (await s.read(server))?.signIn?.tokens.access_token ?? null;
async function signIn(n: string, s = store) {
	const press = s.press(LINEAR);
	expect(await s.save(LINEAR, press, tokens(n))).toBe(true);
	return (await s.read(LINEAR))?.signIn?.id as string;
}

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pl-signins-"));
	file = join(dir, "ended.json");
	db = table();
	store = open();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("a renewal is saved while its sign-in is current; a newer press cancels only a return (B5)", () => {
	it("saves a renewal that ends after the person pressed Sign in again", async () => {
		const id = await signIn("1");
		store.press(LINEAR);
		expect(await store.renewed(LINEAR, id, { access_token: "access-2", token_type: "Bearer", refresh_token: "refresh-2" }, null)).toBe(true);
		expect(await access()).toBe("access-2");
	});
	it("drops a renewal of a sign-in that was replaced", async () => {
		const id = await signIn("1");
		await signIn("9");
		expect(await store.renewed(LINEAR, id, { access_token: "access-2", token_type: "Bearer" }, null)).toBe(false);
		expect(await access()).toBe("access-9");
	});
	it("saves only the newest press's return, in either order", async () => {
		const first = store.press(LINEAR);
		const second = store.press(LINEAR);
		expect(await store.save(LINEAR, second, tokens("second"))).toBe(true);
		expect(await store.save(LINEAR, first, tokens("first"))).toBe(false);
		expect(await access()).toBe("access-second");
	});
	it("drops a return after Sign out", async () => {
		const press = store.press(LINEAR);
		await store.signOut(LINEAR);
		expect(await store.save(LINEAR, press, tokens("1"))).toBe(false);
		expect(await access()).toBeNull();
	});
	it("keeps the refresh token a renewal doesn't repeat", async () => {
		const id = await signIn("1");
		await store.renewed(LINEAR, id, { access_token: "access-2", token_type: "Bearer" }, null);
		expect((await store.read(LINEAR))?.signIn?.tokens.refresh_token).toBe("refresh-1");
	});
});

describe("a sign-in belongs to one added server as approved (B8)", () => {
	it("isn't given to another server, a changed one, or one without an id", async () => {
		await signIn("1");
		expect(await access(store, { id: "srv-2", hash: "h1" })).toBeNull();
		expect(await access(store, { id: "srv-1", hash: "h2" })).toBeNull();
		expect(await access(store, { id: undefined, hash: "h1" } as never)).toBeNull();
		expect(await access()).toBe("access-1");
	});
	it("ends the sign-ins of servers that are gone", async () => {
		const id = await signIn("1");
		await store.keepOnly([]);
		expect(db.keys()).toEqual([]);
		expect(JSON.parse(readFileSync(file, "utf8")).ended).toEqual([id]);
	});
});

describe("a restored database can't bring an ended sign-in back", () => {
	it.each([
		["signed out", (s: SignIns) => s.signOut(LINEAR)],
		["replaced", (s: SignIns) => signIn("2", s)],
		["refused by its service", async (s: SignIns) => s.end(LINEAR, (await s.read(LINEAR))?.signIn?.id as string)],
		["removed", (s: SignIns) => s.keepOnly([])],
	])("%s", async (_how, act) => {
		await signIn("1");
		const backup = db.copy();
		await act(store);
		db.restore(backup);
		expect(await access(open())).toBeNull();
	});
	it("keeps a sign-in that is still the current one", async () => {
		await signIn("1");
		db.restore(db.copy());
		expect(await access(open())).toBe("access-1");
	});
	it.each([
		["lost", () => rmSync(file)],
		["damaged", () => writeFileSync(file, "{\"gen\":")],
	])("asks for every sign-in again once the list is %s, also after a later restore", async (_how, harm) => {
		await signIn("1");
		const backup = db.copy();
		harm();
		expect(await access(open())).toBeNull();
		db.restore(backup);
		expect(await access(open())).toBeNull();
	});
	it("writes the ended id before the database changes", async () => {
		const id = await signIn("1");
		db.setting.upsert = async () => {
			throw new Error("the power went");
		};
		await expect(store.signOut(LINEAR)).rejects.toThrow("the power went");
		expect(JSON.parse(readFileSync(file, "utf8")).ended).toEqual([id]);
		expect(await access(open())).toBeNull();
	});
});

describe("a list of ended sign-ins that can't be read or written for a moment", () => {
	it("is left alone, and is read again by the next call", async () => {
		await signIn("1");
		const text = readFileSync(file, "utf8");
		renameSync(file, `${file}.away`);
		mkdirSync(file);
		const later = open();
		await expect(later.read(LINEAR)).rejects.toMatchObject({ code: "EISDIR" });
		expect(existsSync(`${file}.tmp`)).toBe(false);
		rmdirSync(file);
		renameSync(`${file}.away`, file);
		expect(await access(later)).toBe("access-1");
		expect(readFileSync(file, "utf8")).toBe(text);
	});
	it("fails the first call that can't start one, and not the next", async () => {
		mkdirSync(`${file}.tmp`);
		await expect(store.read(LINEAR)).rejects.toMatchObject({ code: "EISDIR" });
		rmdirSync(`${file}.tmp`);
		await signIn("1");
		expect(await access(open())).toBe("access-1");
	});
	it("keeps the sign-in when its end can't be written, and writes it the next time", async () => {
		const id = await signIn("1");
		const backup = db.copy();
		mkdirSync(`${file}.tmp`);
		await expect(store.signOut(LINEAR)).rejects.toMatchObject({ code: "EISDIR" });
		expect(await access()).toBe("access-1");
		rmdirSync(`${file}.tmp`);
		await store.signOut(LINEAR);
		expect(JSON.parse(readFileSync(file, "utf8")).ended).toEqual([id]);
		db.restore(backup);
		expect(await access(open())).toBeNull();
	});
});

describe("what is held for a server but can't be opened", () => {
	const KEY = "TOOL_SERVER_SIGN_IN:srv-1";
	const held = async () => (await db.setting.findUnique({ where: { key: KEY } }))?.value;
	const NEWER = seal.encryptToBase64({ hash: "h1", signIn: "a newer shape" });
	beforeEach(() => signIn("1"));
	const harm = (value: string) => db.restore(new Map([...db.copy(), [KEY, { key: KEY, value }]]));

	it.each([
		["sealed with another key", "not sealed with this key"],
		["in a newer shape", NEWER],
	])("%s: asks for the sign-in again, and is left as it is until the person acts", async (_how, value) => {
		harm(value);
		const kept = await store.read(LINEAR);
		expect([kept?.signIn, kept?.ended]).toEqual([null, true]);
		expect(await store.change(LINEAR, (k) => ({ ...k, refused: true }))).toBe(false);
		expect(await held()).toBe(value);
		await store.startOver(LINEAR);
		expect((await store.read(LINEAR))?.ended).toBe(true);
		await signIn("2");
		expect(await access(open())).toBe("access-2");
	});
	it("stays blocked inside the network until the person acts", async () => {
		harm("not sealed with this key");
		expect((await store.read(LINEAR))?.inside).toBe(false);
	});
	it("is signed out, and starting over leaves a readable one alone", async () => {
		await store.startOver(LINEAR);
		expect(await access()).toBe("access-1");
		harm("not sealed with this key");
		await store.signOut(LINEAR);
		const kept = await store.read(LINEAR);
		expect([kept?.signIn, kept?.ended]).toEqual([null, false]);
	});
	it("doesn't keep a removed server's sign-in from ending", async () => {
		const other = { id: "srv-2", hash: "h2" };
		await store.save(other, store.press(other), tokens("other"));
		const id = (await store.read(other))?.signIn?.id;
		harm("not sealed with this key");
		await store.keepOnly([]);
		expect(db.keys()).toEqual([]);
		expect(JSON.parse(readFileSync(file, "utf8")).ended).toEqual([id]);
	});
});

describe("what a server keeps beside its sign-in", () => {
	it("says whether its sign-in ended or it never had one", async () => {
		expect((await store.read(LINEAR))?.ended ?? false).toBe(false);
		const id = await signIn("1");
		await store.end(LINEAR, id);
		expect((await store.read(LINEAR))?.ended).toBe(true);
		await signIn("2");
		expect((await store.read(LINEAR))?.ended).toBe(false);
	});
	it("signing out keeps the person's client and allowed addresses, and is not an ended sign-in", async () => {
		await store.change(LINEAR, (k) => ({ ...k, client: { id: "mine", secret: "s" }, allowed: ["a:443 10.0.0.1"] }));
		await signIn("1");
		await store.signOut(LINEAR);
		const kept = await store.read(LINEAR);
		expect([kept?.client, kept?.allowed, kept?.signIn, kept?.ended]).toEqual([{ id: "mine", secret: "s" }, ["a:443 10.0.0.1"], null, false]);
	});
	it("two changes at once both hold", async () => {
		await Promise.all([
			store.change(LINEAR, (k) => ({ ...k, allowed: [...k.allowed, "a"] })),
			store.change(LINEAR, (k) => ({ ...k, allowed: [...k.allowed, "b"] })),
		]);
		expect((await store.read(LINEAR))?.allowed).toEqual(["a", "b"]);
	});
});
