// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 30_000 });

/** The one folder whose delete fails, as a file held open does on Windows. */
const held = vi.hoisted(() => ({ folder: null as string | null }));
vi.mock("../../src/host/config/held-files.js", async (original) => {
	const real = await original<typeof import("../../src/host/config/held-files.js")>();
	return {
		...real,
		rmSync: (...args: Parameters<typeof real.rmSync>) => {
			if (held.folder !== null && resolve(String(args[0])) === held.folder) throw new Error("EPERM: held open");
			return real.rmSync(...args);
		},
	};
});
const pl = new ScenarioApp();
beforeAll(async () => { await pl.boot({ pauseDispatch: true }); }, 60_000);
afterAll(async () => { await pl.dispose(); });

const FAR = new Date("2099-01-01T09:00:00Z");
const gone = (id: string) => `Agent instance ${id} does not exist. Choose another agent in Settings → Agents.`;
const inUse = (label: string, users: string, many = false) =>
	`${label} is in use by ${users}. Stop or change ${many ? "them" : "it"}, then remove the login again.`;

// The settings contract shares one 10-a-second throttle; a 429 waits out the window.
async function created(label: string, tries = 3): Promise<{ id: string; home: string }> {
	try {
		return await pl.api<{ id: string; home: string }>("/settings/agent-instances", { method: "POST", body: { harness: "claude-code", label } });
	} catch (e) {
		if (tries <= 1 || !String(e).includes("→ 429")) throw e;
		await new Promise((r) => setTimeout(r, 1_100));
		return created(label, tries - 1);
	}
}
async function login(label: string) {
	const made = await created(label);
	const folder = dirname(made.home);
	mkdirSync(made.home, { recursive: true });
	writeFileSync(join(made.home, "sign-in"), label);
	return { id: made.id, folder, home: made.home };
}
async function remove(id: string, tries = 3): Promise<Response> {
	const response = await pl.fetchAs("POST", "/agents/instances/remove", { id });
	if (tries <= 1 || response.status !== 429) return response;
	await new Promise((r) => setTimeout(r, 1_100));
	return remove(id, tries - 1);
}
const listed = async () => (await pl.api<{ instances: { id: string }[] }>("/settings/harnesses")).instances.map((i) => i.id);
async function schedule(name: string, agentInstance: string, enabled = true) {
	const prisma = await pl.prisma();
	return prisma.schedule.create({
		data: { name, brief: "Look.", recurrence: JSON.stringify({ type: "cron", expr: "0 9 * * *", timezone: "UTC" }), harness: "claude-code", agentInstance, bindingsHash: "h", enabled },
	});
}
async function thread(title: string, agentInstance: string, status: string) {
	const prisma = await pl.prisma();
	return prisma.thread.create({ data: { status, title, harness: "claude-code", agentInstance } });
}

it("refuses with CONFLICT while a pending run names the login, and keeps its row and folder", async () => {
	const a = await login("Busy pending");
	await thread("Pending look", a.id, "pending");
	const response = await remove(a.id);
	expect(response.status).toBe(409);
	expect(await response.json()).toMatchObject({ code: "CONFLICT", message: inUse("Busy pending", "run “Pending look”") });
	expect(await listed()).toContain(a.id);
	expect(existsSync(join(a.home, "sign-in"))).toBe(true);
});

it("refuses while a running run names the login", async () => {
	const a = await login("Busy running");
	await thread("Running look", a.id, "running");
	const response = await remove(a.id);
	expect(response.status).toBe(409);
	expect(await response.json()).toMatchObject({ message: inUse("Busy running", "run “Running look”") });
});

it("refuses while a paused schedule is bound to the login", async () => {
	const a = await login("Busy schedule");
	await schedule("Nightly", a.id, false);
	const response = await remove(a.id);
	expect(response.status).toBe(409);
	expect(await response.json()).toMatchObject({ code: "CONFLICT", message: inUse("Busy schedule", "schedule “Nightly”") });
	expect(await listed()).toContain(a.id);
	expect(existsSync(join(a.home, "sign-in"))).toBe(true);
});

it("refuses while a finished thread has a pending wake, and removes once the wake is done", async () => {
	const a = await login("Busy session");
	const t = await thread("Parked session", a.id, "completed");
	const prisma = await pl.prisma();
	const wake = await prisma.threadWake.create({ data: { threadId: t.id, kind: "agent", at: FAR, reason: "later" } });
	const response = await remove(a.id);
	expect(response.status).toBe(409);
	expect(await response.json()).toMatchObject({ message: inUse("Busy session", "live session “Parked session”") });
	await prisma.threadWake.update({ where: { id: wake.id }, data: { state: "done" } });
	expect((await remove(a.id)).status).toBe(200);
	expect(await listed()).not.toContain(a.id);
});

it("names every user, in run, schedule, session order, and says 'them'", async () => {
	const a = await login("Busy all");
	await thread("R", a.id, "running");
	await schedule("S", a.id);
	const t = await thread("L", a.id, "completed");
	const prisma = await pl.prisma();
	await prisma.threadWake.create({ data: { threadId: t.id, kind: "agent", at: FAR, reason: "later" } });
	const response = await remove(a.id);
	expect(response.status).toBe(409);
	expect(await response.json()).toMatchObject({ message: inUse("Busy all", "run “R”, schedule “S”, live session “L”", true) });
});

it("does not count a finished thread with no pending wake, nor another login's schedule", async () => {
	const a = await login("Free");
	const other = await login("Other");
	await thread("Done long ago", a.id, "completed");
	await schedule("Elsewhere", other.id);
	const response = await remove(a.id);
	expect(response.status).toBe(200);
	expect(await response.json()).toEqual({});
});

it("removes an unused login's row and folder and leaves another login and its folder", async () => {
	const a = await login("Gone soon");
	const keep = await login("Kept");
	expect((await remove(a.id)).status).toBe(200);
	expect(await listed()).not.toContain(a.id);
	expect(existsSync(a.folder)).toBe(false);
	expect(await listed()).toContain(keep.id);
	expect(existsSync(join(keep.home, "sign-in"))).toBe(true);
});

it("answers a second remove with the does-not-exist message once row and folder are gone", async () => {
	const a = await login("Twice");
	expect((await remove(a.id)).status).toBe(200);
	const again = await remove(a.id);
	expect(again.status).toBe(400);
	expect(await again.json()).toMatchObject({ code: "BAD_REQUEST", message: gone(a.id) });
});

it("a retry with the row gone deletes the folder a failed delete left behind", async () => {
	const a = await login("Leftover");
	const prisma = await pl.prisma();
	await prisma.agentInstance.delete({ where: { id: a.id } });
	expect(existsSync(a.folder)).toBe(true);
	expect((await remove(a.id)).status).toBe(200);
	expect(existsSync(a.folder)).toBe(false);
});

it("a run starting at the same moment as a remove leaves one winner and no live run naming a missing login", async () => {
	const seen: { outcome: string; rowThere: boolean; live: number }[] = [];
	// The removes above share the 10-a-second throttle; a 429 is neither side winning.
	await new Promise((r) => setTimeout(r, 1_100));
	for (let i = 0; i < 6; i++) {
		const a = await login(`Race ${i}`);
		const [start, gone_] = await Promise.all([
			pl.fetchAs("POST", "/threads", { subject: { kind: "none" }, text: "go", harness: "claude-code", agentInstance: a.id }),
			remove(a.id),
		]);
		const prisma = await pl.prisma();
		seen.push({
			outcome: `${start.status}/${gone_.status}`,
			rowThere: (await listed()).includes(a.id),
			// Dispatch is paused, so an admitted start is a queued job with no thread row yet.
			live: await prisma.job.count({ where: { payload: { contains: a.id }, status: { in: ["pending", "running"] } } }),
		});
	}
	// Either the thread started and the remove was refused, or the remove won and the start was refused.
	const allowed = [
		{ outcome: "200/409", rowThere: true, live: 1 },
		{ outcome: "412/200", rowThere: false, live: 0 },
	];
	expect(seen).toHaveLength(6);
	expect(seen.filter((s) => !allowed.some((a) => isDeepStrictEqual(a, s)))).toEqual([]);
});

it("keeps the login while its folder cannot be deleted, and removes both once it can", async () => {
	const a = await login("Held open");
	held.folder = resolve(a.folder);
	const refused = await remove(a.id);
	const after = { status: refused.status, body: await refused.json(), listed: (await listed()).includes(a.id), file: existsSync(join(a.home, "sign-in")) };
	held.folder = null;
	expect(after).toMatchObject({
		status: 400,
		body: {
			code: "BAD_REQUEST",
			message: `Its folder ${a.folder} could not be deleted (EPERM: held open), so the login is kept. Close anything using it, then remove it again.`,
		},
		listed: true,
		file: true,
	});

	expect((await remove(a.id)).status).toBe(200);
	expect(await listed()).not.toContain(a.id);
	expect(existsSync(a.folder)).toBe(false);
});

/** An accepted follow-up: the thread row still names `from`, its job payload switches to `to`. */
async function followUp(title: string, from: string, to: string, status: string) {
	const t = await thread(title, from, status === "succeeded" ? "completed" : status);
	const prisma = await pl.prisma();
	await prisma.job.create({
		data: {
			threadId: t.id,
			status,
			payload: JSON.stringify({
				threadId: t.id,
				resume: { text: "carry on", mode: "queue", restore: { status: "completed", completedAt: null, error: null }, to: { harness: "claude-code", agentInstance: to } },
			}),
		},
	});
}

it.each(["pending", "running"])("refuses while a %s follow-up job switches a thread to the login", async (status) => {
	const from = await login(`From ${status}`);
	const to = await login(`To ${status}`);
	await followUp(`Switching ${status}`, from.id, to.id, status);
	const response = await remove(to.id);
	expect(response.status).toBe(409);
	expect(await response.json()).toMatchObject({ code: "CONFLICT", message: inUse(`To ${status}`, `run “Switching ${status}”`) });
	expect(await listed()).toContain(to.id);
	expect(existsSync(join(to.home, "sign-in"))).toBe(true);
});

it("does not count a finished follow-up job that switched to the login", async () => {
	const from = await login("From done");
	const to = await login("To done");
	await followUp("Switched", from.id, to.id, "succeeded");
	expect((await remove(to.id)).status).toBe(200);
});
