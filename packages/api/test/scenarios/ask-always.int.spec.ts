// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Allowance, CanonicalEvent, OpenThread } from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 60_000 });

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

const list = () => pl.api<Allowance[]>("/allowances");

// What one walk holds everywhere would answer the next one's asks.
afterEach(async () => {
	for (const a of await list()) await pl.api(`/allowances/${a.id}`, { method: "DELETE" });
});

const events = async (id: string) =>
	(await pl.api<{ events: CanonicalEvent[] }>(`${threadPath(id)}/events?limit=200`)).events;

const asksOf = (all: CanonicalEvent[]) =>
	all.flatMap((e) => (e.kind === "permission_ask" ? [e] : []));

/** The thread's asks once it has `n` of them. */
const askNumber = async (id: string, n: number) => {
	const asks = await eventually(
		async () => asksOf(await events(id)),
		(all) => all.length >= n,
		`ask ${n}`,
		30_000,
	);
	const ask = asks[n - 1];
	if (!ask) throw new Error(`no ask ${n}`);
	return ask;
};

const start = async (repositoryId: string) =>
	(
		await pl.api<{ investigationId: string }>("/threads", {
			method: "POST",
			body: {
				subject: { kind: "project", repositoryId },
				text: "fake-session:ask-again Run the tests",
				accessLevel: "supervised",
			},
		})
	).investigationId;

const answer = (id: string, askId: string, body: object) =>
	pl.api(`${threadPath(id)}/asks/${askId}`, {
		method: "POST",
		body: { answer: { kind: "permission", ...body } },
	});

const saidIn = (all: CanonicalEvent[]) =>
	all.flatMap((e) => (e.kind === "agent_step" ? [e.text] : [])).join("");

/** The record once the agent said `words` and its turn ended. */
const finished = async (id: string, words: string) => {
	await eventually(
		() => events(id),
		(all) => saidIn(all).includes(words),
		`the agent says "${words}"`,
		30_000,
	);
	await eventually(
		() => pl.api<{ status: string }>(threadPath(id)),
		(t) => t.status === "completed",
		"the turn to end",
		30_000,
	);
	return events(id);
};

describe("Walk: a person always allows a command of an agent that offers no standing yes", () => {
	it("Given a project's thread, When the person always allows its test command, Then the agent hears one yes, the next test runs unasked, anything else still asks, and another project is not covered", async () => {
		const project = await pl.projectWithRepo("always-here");
		const id = await start(project.id);
		const first = await askNumber(id, 1);
		expect(first).toMatchObject({
			allow: { kind: "command", rule: "pnpm test", label: "pnpm test" },
			says: "Run the cart tests",
		});
		await answer(id, first.askId, { decision: "approve", scope: "always" });
		expect(saidIn(await finished(id, "The cart tests ran."))).toContain("Permission reply: once.");

		const listed = await pl.api<Allowance[]>("/allowances");
		expect(listed.map(({ kind, rule, place, everywhere }) => ({ kind, rule, place, everywhere }))).toEqual([
			{
				everywhere: false,
				kind: "command",
				rule: "pnpm test",
				place: { kind: "project", id: project.id, name: "repo-always-here" },
			},
		]);

		await pl.api(`${threadPath(id)}/messages`, { method: "POST", body: { text: "Again" } });
		const second = await askNumber(id, 2);
		expect(second.detail).toBe("pnpm publish");
		await answer(id, second.askId, { decision: "deny" });

		const elsewhere = await start((await pl.projectWithRepo("always-there")).id);
		expect((await askNumber(elsewhere, 1)).detail).toBe("pnpm test cart");
		await pl.api(`${threadPath(elsewhere)}/cancel`, { method: "POST" });
	});

	it("Given a command always allowed, When the person takes it back while the thread is open, Then the next one asks, and the thread opens at its end unless a link names an item", async () => {
		const project = await pl.projectWithRepo("taken-back");
		const id = await start(project.id);
		await answer(id, (await askNumber(id, 1)).askId, { decision: "approve", scope: "always" });
		await finished(id, "The cart tests ran.");
		const mine = (await pl.api<Allowance[]>("/allowances")).find((a) => a.place.id === project.id);
		const left = await pl.api<Allowance[]>(`/allowances/${mine?.id}`, { method: "DELETE" });
		expect(left.filter((a) => a.place.id === project.id)).toEqual([]);

		await pl.api(`${threadPath(id)}/messages`, { method: "POST", body: { text: "Again" } });
		const next = await askNumber(id, 2);
		expect(next.detail).toBe("pnpm test checkout");

		const [first] = await events(id);
		const opening = `${first?.branchId}:${first?.seq}`;
		const window = (query: string) =>
			pl.api<OpenThread>(`${threadPath(id)}/window?at=${opening}${query}`);
		const back = await window("&position=unread");
		expect(back.landing).toBeNull();
		expect(back.state.openAsks.map((a) => a.askId)).toEqual([next.askId]);
		expect((await window("")).landing).toBe(opening);
		await pl.api(`${threadPath(id)}/cancel`, { method: "POST" });
	});
});

/** A run held before its ask until `go`: in a project, or with no project. */
const held = async (key: string, repositoryId: string | null) => {
	const { investigationId: id } = await pl.api<{ investigationId: string }>("/threads", {
		method: "POST",
		body: {
			subject: repositoryId ? { kind: "project", repositoryId } : { kind: "none" },
			text: `fake-session:ask-held ${key}`,
			accessLevel: "supervised",
		},
	});
	// Going, not queued: it has its reader of what is always allowed.
	await eventually(
		() => pl.api<{ status: string }>(threadPath(id)),
		(t) => t.status === "running",
		`${key} to be running`,
		30_000,
	);
	await eventually(
		() => pl.api<{ session: unknown }>(threadPath(id)),
		(t) => !!t.session,
		`${key} to have a session`,
		30_000,
	);
	return { id, go: () => releaseRun(key, pl.fakeState) };
};

const ranUnasked = async (id: string) => {
	const all = await finished(id, "The cart tests ran.");
	expect(asksOf(all)).toEqual([]);
	expect(saidIn(all)).toContain("Permission reply: once.");
};

const asked = async (id: string) => {
	const ask = await askNumber(id, 1);
	expect(ask.detail).toBe("pnpm test cart");
	await pl.api(`${threadPath(id)}/cancel`, { method: "POST" });
};

const widen = (id: string, everywhere: boolean) =>
	pl.api<Allowance[]>(`/allowances/${id}`, { method: "PATCH", body: { everywhere } });

/** A thread that always allowed the test command, and what it was answered with. */
const allowedIn = async (repositoryId: string | null) => {
	const { id, go } = await held(`first-${repositoryId ?? "none"}-${Date.now()}`, repositoryId);
	go();
	const ask = await askNumber(id, 1);
	const reply = await answer(id, ask.askId, { decision: "approve", scope: "always" });
	await finished(id, "The cart tests ran.");
	return { id, reply };
};

describe("Walk: a person lets an Always allow hold in every project", () => {
	it("Given a command always allowed in one project, When the person makes it hold everywhere while other threads are already running, Then they run it unasked, And set back it counts only in its own project again", async () => {
		const home = await pl.projectWithRepo("wide-home");
		const away = await pl.projectWithRepo("wide-away");
		await allowedIn(home.id);
		const [mine] = await list();
		if (!mine) throw new Error("nothing held");

		// Two at a time: a run held before its ask takes one of the dispatch cap's places.
		for (const [kind, repositoryId] of [
			["project", away.id],
			["no-project", null],
		] as const) {
			const running = await held(`wide-${kind}`, repositoryId);
			const after = await held(`narrow-${kind}`, repositoryId);
			const widened = await widen(mine.id, true);
			expect(widened.map((a) => [a.id, a.everywhere, a.place.id])).toEqual([[mine.id, true, home.id]]);
			running.go();
			await ranUnasked(running.id);

			const narrowed = await widen(mine.id, false);
			expect(narrowed.map((a) => [a.id, a.everywhere])).toEqual([[mine.id, false]]);
			after.go();
			await asked(after.id);
		}
		const own = await held("wide-own", home.id);
		own.go();
		await ranUnasked(own.id);
	});

	it("Given a command held everywhere, When it is always allowed again, Then nothing is added or changed", async () => {
		const home = await pl.projectWithRepo("again-home");
		const away = await pl.projectWithRepo("again-away");
		// Asked before the first is widened, answered after.
		const waiting = await held("again-waiting", away.id);
		waiting.go();
		const ask = await askNumber(waiting.id, 1);
		await allowedIn(home.id);
		const [mine] = await list();
		if (!mine) throw new Error("nothing held");
		const widened = await widen(mine.id, true);

		const reply = await answer(waiting.id, ask.askId, { decision: "approve", scope: "always" });
		expect(reply).toStrictEqual({ outcome: "approved" });
		expect(await list()).toEqual(widened);
	});

	it("Given an ask in a project, When the person always allows it in every project, Then the list names that ask, the agent hears one yes, And another project runs it unasked", async () => {
		const home = await pl.projectWithRepo("straight-home");
		const away = await pl.projectWithRepo("straight-away");
		const first = await held("straight-first", home.id);
		first.go();
		const ask = await askNumber(first.id, 1);
		await answer(first.id, ask.askId, { decision: "approve", scope: "always", everywhere: true });
		expect(saidIn(await finished(first.id, "The cart tests ran."))).toContain("Permission reply: once.");
		expect((await list()).map((a) => [a.place.id, a.everywhere, a.askId])).toEqual([
			[home.id, true, ask.askId],
		]);

		const other = await held("straight-other", away.id);
		other.go();
		await ranUnasked(other.id);
	});

	it("Given a command held for one project, When another project's waiting ask allows it everywhere, Then each keeps a row of its own", async () => {
		const home = await pl.projectWithRepo("two-home");
		const away = await pl.projectWithRepo("two-away");
		const waiting = await held("two-waiting", away.id);
		waiting.go();
		const ask = await askNumber(waiting.id, 1);
		await allowedIn(home.id);
		await answer(waiting.id, ask.askId, { decision: "approve", scope: "always", everywhere: true });
		expect((await list()).map((a) => [a.place.id, a.everywhere])).toEqual([
			[away.id, true],
			[home.id, false],
		]);
	});

	it("Given two things allowed, When one is widened, Then the list stays newest first, And an id that is not held is not found", async () => {
		const older = await pl.projectWithRepo("order-older");
		const newer = await pl.projectWithRepo("order-newer");
		await allowedIn(older.id);
		await allowedIn(newer.id);
		const before = await list();
		expect(before.map((a) => [a.place.id, a.everywhere])).toEqual([
			[newer.id, false],
			[older.id, false],
		]);
		const oldest = before[1]?.id ?? "";
		expect((await widen(oldest, true)).map((a) => [a.place.id, a.everywhere])).toEqual([
			[newer.id, false],
			[older.id, true],
		]);

		const res = await pl.fetchAs("PATCH", "/allowances/00000000-0000-4000-8000-0000000000aa", {
			everywhere: true,
		});
		expect({ status: res.status, body: await res.json() }).toMatchObject({
			status: 404,
			body: { code: "NOT_FOUND", message: "It is no longer always allowed." },
		});
		expect((await list()).map((a) => a.everywhere)).toEqual([false, true]);
	});

	it("Given a thread with no project, When it always allows, Then it holds in that thread alone", async () => {
		const { id, reply } = await allowedIn(null);
		expect(reply).toStrictEqual({ outcome: "approved" });
		expect((await list()).map((a) => [a.place.kind, a.place.id, a.everywhere])).toEqual([
			["thread", id, false],
		]);
		const next = await held("loose-next", null);
		next.go();
		await asked(next.id);
	});

	it("Given two projects that allowed something, When both are removed, Then only the one held everywhere stays listed, unnamed, and can be taken back", async () => {
		const wide = await pl.projectWithRepo("gone-wide");
		const narrow = await pl.projectWithRepo("gone-narrow");
		await allowedIn(wide.id);
		await allowedIn(narrow.id);
		const mine = (await list()).find((a) => a.place.id === wide.id);
		if (!mine) throw new Error("nothing held");
		await widen(mine.id, true);
		for (const project of [wide, narrow])
			await pl.api(`/repositories/${project.id}`, { method: "DELETE", body: {} });

		expect((await list()).map((a) => [a.id, a.everywhere, a.place])).toEqual([
			[mine.id, true, { kind: "project", id: wide.id, name: null }],
		]);
		expect(await pl.api(`/allowances/${mine.id}`, { method: "DELETE" })).toEqual([]);
	});

	it("Given a list stored before rows said where they hold, When it is read, Then each counts only in its own project", async () => {
		const home = await pl.projectWithRepo("old-home");
		const away = await pl.projectWithRepo("old-away");
		const value = JSON.stringify([
			{
				id: "00000000-0000-4000-8000-0000000000bb",
				kind: "command",
				rule: "pnpm test",
				label: "pnpm test",
				place: { kind: "project", id: home.id },
				at: "2026-11-01T10:00:00.000Z",
			},
		]);
		const { setting } = await pl.prisma();
		const row = { value, type: "json", category: "permissions" };
		await setting.upsert({ where: { key: "ALLOWANCES" }, create: { key: "ALLOWANCES", ...row }, update: row });

		expect((await list()).map((a) => [a.place.id, a.everywhere])).toEqual([[home.id, false]]);
		const other = await held("old-other", away.id);
		other.go();
		await asked(other.id);
		const own = await held("old-own", home.id);
		own.go();
		await ranUnasked(own.id);
	});
});
