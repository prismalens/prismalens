// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Removing a project hides it with its threads and schedules, stops what runs first, never touches the
 * disk, and adding the same folder back shows it all again (spec-project-removal row 1). Real SQLite,
 * real HTTP routes; only a lifecycle failure is forced.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 15_000 }); // real routes, git and a booted app; 3x the slowest, at least 5 s (#1154)

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot({ pauseDispatch: true });
}, 120_000);

afterAll(async () => {
	await pl.dispose();
}, 120_000);

type Refused = { status: number; body: { code?: string; message?: string; data?: unknown } };
/** The HTTP status and JSON body of a refused call (ScenarioApp.api throws `METHOD path → status: body`). */
async function refused(call: Promise<unknown>): Promise<Refused> {
	const error = await call.then(
		() => null,
		(e: Error) => e,
	);
	if (!error) throw new Error("expected the call to be refused");
	const m = /→ (\d+): (.*)$/s.exec(error.message);
	if (!m) throw error;
	return { status: Number(m[1]), body: JSON.parse(m[2] as string) };
}

const lifecycle = async () => {
	const { ThreadLifecycleService } = await import("../../src/modules/threads/thread-lifecycle.service.js");
	return pl.resolve<InstanceType<typeof ThreadLifecycleService>>(ThreadLifecycleService)!;
};
const repositories = async () => {
	const { RepositoriesService } = await import("../../src/modules/repositories/repositories.service.js");
	return pl.resolve<InstanceType<typeof RepositoriesService>>(RepositoriesService)!;
};

let seq = 0;
/** A folder project, and the rows a removal hides: one thread per status, a schedule and the thread's jobs. */
async function project(statuses: string[] = ["completed"]) {
	const name = `rm-${++seq}-${Math.random().toString(36).slice(2, 8)}`;
	const folder = pl.localRepo(name);
	const added = await pl.api<{ id: string }>("/repositories/source", { method: "POST", body: { source: folder } });
	const prisma = await pl.prisma();
	const threads: Awaited<ReturnType<typeof prisma.investigation.create>>[] = [];
	for (const [i, status] of statuses.entries())
		threads.push(
			await prisma.investigation.create({
				data: { kind: "chat", status, title: `${name} thread ${i}`, repositoryId: added.id },
			}),
		);
	const schedule = await prisma.schedule.create({
		data: {
			name: `${name} schedule`,
			brief: "Look.",
			recurrence: JSON.stringify({ type: "cron", expr: "0 9 * * *", timezone: "UTC" }),
			harness: "claude-code",
			bindingsHash: "h",
			repositoryId: added.id,
		},
	});
	const first = threads[0]!;
	const wake = await prisma.threadWake.create({
		data: { investigationId: first.id, kind: "agent", at: new Date("2026-07-01T09:00:00Z"), reason: "r" },
	});
	const cron = await prisma.cronJob.create({
		// A job with no nextAt is expired, and a cron tick deletes it mid-test.
		data: { investigationId: first.id, name: "c", schedule: "0 9 * * *", prompt: "p", nextAt: new Date(Date.now() + 365 * 86_400_000) },
	});
	const attention = await prisma.attentionEvent.create({
		data: { investigationId: first.id, kind: "finished", ordinal: 1, generation: 1, notify: true },
	});
	const pr = await prisma.pullRequest.create({
		data: {
			investigationId: first.id,
			host: "github",
			repo: "o/r",
			url: `https://github.com/o/r/pull/${seq}`,
			number: seq,
			source: "user",
		},
	});
	const subscription = await prisma.prSubscription.create({
		data: { investigationId: first.id, prId: pr.id, url: pr.url, createdBy: "user", spec: "{}" },
	});
	return { id: added.id, folder, threads, schedule, wake, cron, attention, subscription };
}
type World = Awaited<ReturnType<typeof project>>;

const remove = (id: string, stopRunning?: boolean) =>
	pl.api<{ stopped: number }>(`/repositories/${id}`, {
		method: "DELETE",
		body: stopRunning === undefined ? {} : { stopRunning },
	});
const removedAt = async (id: string) =>
	(await (await pl.prisma()).withRemoved.repository.findUniqueOrThrow({ where: { id } })).removedAt;

describe("Remove a project (spec-project-removal row 1)", () => {
	describe("what Remove shows and refuses", () => {
		it("counts the project's threads, the running ones (pending and running) and its schedules", async () => {
			const p = await project(["running", "pending", "completed"]);
			expect(await pl.api(`/repositories/${p.id}/removal`)).toEqual({ threads: 3, running: 2, schedules: 1 });
		});

		it("refuses with 409 {reason: running, running: 2} while two threads run, and changes nothing", async () => {
			const p = await project(["running", "pending", "completed"]);
			const r = await refused(remove(p.id));
			expect(r.status).toBe(409);
			expect(r.body).toMatchObject({ code: "CONFLICT", data: { reason: "running", running: 2 } });
			expect(await removedAt(p.id)).toBeNull();
			const statuses = (await (await pl.prisma()).investigation.findMany({ where: { repositoryId: p.id }, orderBy: { title: "asc" } })).map((t) => t.status);
			expect(statuses).toEqual(["running", "pending", "completed"]);
		});

		it("refuses a project linked to a service with 409 and leaves it shown", async () => {
			const service = await pl.serviceWithRepo(`linked-${++seq}`);
			const prisma = await pl.prisma();
			const link = await prisma.serviceRepository.findFirstOrThrow({ where: { serviceId: service.id } });
			const r = await refused(remove(link.repositoryId));
			expect(r.status).toBe(409);
			expect(r.body.message).toBe("This project is linked to a service. Unlink it from the service first.");
			expect(await removedAt(link.repositoryId)).toBeNull();
		});
	});

	describe("stopping what runs", () => {
		it("with stopRunning hands both threads to the lifecycle to stop and end, and only then hides the project", async () => {
			const p = await project(["running", "pending"]);
			const life = await lifecycle();
			const order: string[] = [];
			const hidden = async () => ((await removedAt(p.id)) !== null ? "hidden" : "shown");
			const realStop = life.stopRunning.bind(life);
			const realEnd = life.endProcesses.bind(life);
			const stop = vi.spyOn(life, "stopRunning").mockImplementation(async (ids) => {
				order.push(`stop:${[...ids].sort().join(",")}:${await hidden()}`);
				return realStop(ids);
			});
			const end = vi.spyOn(life, "endProcesses").mockImplementation(async (ids) => {
				order.push(`end:${[...ids].sort().join(",")}:${await hidden()}`);
				return realEnd(ids);
			});
			try {
				expect(await remove(p.id, true)).toEqual({ stopped: 2 });
			} finally {
				stop.mockRestore();
				end.mockRestore();
			}
			const ids = p.threads.slice(0, 2).map((t) => t.id).sort();
			expect(order).toEqual([`stop:${ids.join(",")}:shown`, `end:${ids.join(",")}:shown`]);
			expect(await removedAt(p.id)).toBeInstanceOf(Date);
			const live = await (await pl.prisma()).withRemoved.investigation.count({
				where: { repositoryId: p.id, status: { in: ["pending", "running"] } },
			});
			expect(live).toBe(0);
		});

		it("with stopRunning ends the real process a thread's run left running, and hides the project", async () => {
			const { runDirFor } = await import("../../src/infrastructure/dispatch/investigation-run.js");
			const { writeReceipt, recordLeftovers, stampOf } = await import("../../src/infrastructure/dispatch/harness-receipt.js");
			const p = await project(["running"]);
			const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], {
				detached: process.platform !== "win32", // leads its own group on POSIX, as a harness does
				stdio: "ignore",
				windowsHide: true,
			});
			const pid = child.pid as number;
			const exited = () => {
				try {
					process.kill(pid, 0);
					return false;
				} catch (e) {
					return (e as NodeJS.ErrnoException).code === "ESRCH";
				}
			};
			try {
				const runDir = runDirFor(p.threads[0]!.id);
				mkdirSync(runDir, { recursive: true });
				writeReceipt(runDir, pid, undefined, stampOf(pid));
				await recordLeftovers(runDir);
				expect(exited()).toBe(false);

				expect(await remove(p.id, true)).toEqual({ stopped: 1 });

				const deadline = Date.now() + 10_000;
				while (!exited() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
				expect(exited()).toBe(true);
				expect(await removedAt(p.id)).toBeInstanceOf(Date);
			} finally {
				child.kill("SIGKILL");
			}
		});

		it("removes nothing, with 409 'Nothing was removed:' naming each still-live thread, when stopping fails", async () => {
			const p = await project(["running", "pending", "completed"]);
			const life = await lifecycle();
			const stop = vi.spyOn(life, "stopRunning").mockRejectedValueOnce(new Error("the agent did not answer"));
			const end = vi.spyOn(life, "endProcesses");
			try {
				const r = await refused(remove(p.id, true));
				expect(r.status).toBe(409);
				const title = (i: number) => `"${p.threads[i]?.title}"`;
				expect(r.body.message?.startsWith("Nothing was removed:")).toBe(true);
				expect(r.body.message).toContain(title(0));
				expect(r.body.message).toContain(title(1));
				expect(r.body.message).not.toContain(title(2));
				expect(r.body.data).toEqual({ reason: "running", running: 2 });
				expect(end).not.toHaveBeenCalled();
			} finally {
				stop.mockRestore();
				end.mockRestore();
			}
			expect(await removedAt(p.id)).toBeNull();
			expect((await pl.api<{ running: number }>(`/repositories/${p.id}/removal`)).running).toBe(2);
		});

		it("removes with no stopRunning when nothing runs, and reports stopped 0", async () => {
			const p = await project(["completed"]);
			expect(await remove(p.id)).toEqual({ stopped: 0 });
			expect(await removedAt(p.id)).toBeInstanceOf(Date);
		});
	});

	describe("what a removed project hides", () => {
		let gone: World;
		let kept: World;
		beforeEach(async () => {
			gone = await project(["completed", "completed"]);
			kept = await project(["completed", "completed"]);
			await remove(gone.id);
		});

		// One closure per (model, read): the rows of `gone` or `kept` an unfiltered read returns.
		const reads = async () => {
			const p = await pl.prisma();
			const id = (w: World) => ({
				Repository: w.id,
				Investigation: w.threads.map((t) => t.id),
				Schedule: w.schedule.id,
				ThreadWake: w.wake.id,
				CronJob: w.cron.id,
				PrSubscription: w.subscription.id,
				AttentionEvent: w.attention.id,
			});
			const both = (key: keyof ReturnType<typeof id>) => ({ in: [id(gone)[key], id(kept)[key]].flat() });
			return { p, id, both };
		};

		it.each([
			["repository", "Repository", 1],
			["investigation", "Investigation", 2],
			["schedule", "Schedule", 1],
			["threadWake", "ThreadWake", 1],
			["cronJob", "CronJob", 1],
			["prSubscription", "PrSubscription", 1],
			["attentionEvent", "AttentionEvent", 1],
		] as const)("%s: findMany, findFirst, count, groupBy and aggregate skip the removed project's rows", async (model, key, shown) => {
			const { p, id, both } = await reads();
			const d = (p as any)[model];
			const where = { id: both(key) };
			const keptIds = [id(kept)[key]].flat().sort();
			// Hidden, not deleted: a lookup by id still finds every one of the removed project's rows.
			const goneIds = [id(gone)[key]].flat();
			const found = await Promise.all(goneIds.map(async (rowId) => (await d.findUnique({ where: { id: rowId } }))?.id));
			expect(found).toEqual(goneIds);
			expect((await d.findMany({ where })).map((r: { id: string }) => r.id).sort()).toEqual(keptIds);
			expect(await d.findFirst({ where: { id: { in: [id(gone)[key]].flat() } } })).toBeNull();
			expect(await d.count({ where })).toBe(shown);
			expect((await d.groupBy({ by: ["id"], where })).map((r: { id: string }) => r.id).sort()).toEqual(keptIds);
			expect((await d.aggregate({ where, _count: { id: true } }))._count.id).toBe(shown);
		});

		it("findUnique by id still returns the removed project, a thread and a schedule; withRemoved sees all of them", async () => {
			const p = await pl.prisma();
			expect((await p.repository.findUnique({ where: { id: gone.id } }))?.removedAt).toBeInstanceOf(Date);
			expect((await p.investigation.findUnique({ where: { id: gone.threads[0]!.id } }))?.repositoryId).toBe(gone.id);
			expect((await p.schedule.findUnique({ where: { id: gone.schedule.id } }))?.repositoryId).toBe(gone.id);
			const all = p.withRemoved;
			expect((await all.repository.findMany({ where: { id: { in: [gone.id, kept.id] } } })).map((r) => r.id).sort()).toEqual([gone.id, kept.id].sort());
			expect(await all.investigation.count({ where: { repositoryId: gone.id } })).toBe(2);
			expect(await all.schedule.count({ where: { repositoryId: gone.id } })).toBe(1);
		});

		it("findById answers null for the removed project and the row for a kept one", async () => {
			const repos = await repositories();
			expect((await (await pl.prisma()).repository.findUnique({ where: { id: gone.id } }))?.id).toBe(gone.id);
			expect(await repos.findById(gone.id)).toBeNull();
			expect((await repos.findById(kept.id))?.id).toBe(kept.id);
		});

		it("Remove never deletes a row, the folder or its .git", async () => {
			const p = await pl.prisma();
			expect(await p.withRemoved.investigation.count({ where: { repositoryId: gone.id } })).toBe(2);
			expect(await p.withRemoved.schedule.count({ where: { repositoryId: gone.id } })).toBe(1);
			expect(existsSync(join(gone.folder, ".git"))).toBe(true);
			expect(existsSync(join(gone.folder, "README.md"))).toBe(true);
		});

		it("a thread search finds the kept project's message and never the removed one's", async () => {
			const token = `needle${Math.random().toString(36).slice(2, 10)}`;
			const p = await pl.prisma();
			for (const [w, label] of [[gone, "gone"], [kept, "kept"]] as const) {
				const t = w.threads[0]!;
				await p.investigationEvent.create({
					data: {
						investigationId: t.id,
						seq: 0,
						branchId: "main",
						event: JSON.stringify({
							kind: "operator_message",
							runId: t.id,
							branchId: "main",
							path: [],
							seq: 0,
							ts: "2026-11-12T08:00:00.000Z",
							text: `${token} ${label}`,
							mode: "queue",
							delivered: true,
						}),
					},
				});
			}
			const found = await pl.api<{ hits: { threadId: string }[] }>(`/threads/search-messages?q=${token}`);
			expect(found.hits.map((h) => h.threadId)).toEqual([kept.threads[0]!.id]);
		});

		it("starting a thread on the removed project is NOT_FOUND 'Project not found'", async () => {
			const r = await refused(
				pl.api("/threads", { method: "POST", body: { subject: { kind: "project", repositoryId: gone.id }, text: "hello" } }),
			);
			expect(r.status).toBe(404);
			expect(r.body).toMatchObject({ code: "NOT_FOUND", message: "Project not found" });
			expect(await (await pl.prisma()).withRemoved.investigation.count({ where: { repositoryId: gone.id } })).toBe(2);
		});

		it("a follow-up to a removed project's thread is NOT_FOUND 'Thread <id> not found' and starts nothing", async () => {
			const prisma = await pl.prisma();
			const thread = gone.threads[0]!;
			await prisma.withRemoved.investigation.update({ where: { id: thread.id }, data: { workspace: gone.folder } });
			const r = await refused(pl.api(`/threads/${thread.id}/messages`, { method: "POST", body: { text: "hello" } }));
			expect(r.status).toBe(404);
			expect(r.body).toMatchObject({ code: "NOT_FOUND", message: `Thread ${thread.id} not found` });
			const after = await prisma.withRemoved.investigation.findUniqueOrThrow({ where: { id: thread.id } });
			expect(after.status).toBe("completed");
		});

		it("adding the same folder again clears removedAt on the same row, and its threads and schedule show again", async () => {
			const again = await pl.api<{ id: string }>("/repositories/source", { method: "POST", body: { source: gone.folder } });
			expect(again.id).toBe(gone.id);
			expect(await removedAt(gone.id)).toBeNull();
			const p = await pl.prisma();
			expect((await p.investigation.findMany({ where: { repositoryId: gone.id } })).map((t) => t.id).sort()).toEqual(gone.threads.map((t) => t.id).sort());
			expect((await p.schedule.findMany({ where: { repositoryId: gone.id } })).map((s) => s.id)).toEqual([gone.schedule.id]);
			expect(await pl.api(`/repositories/${gone.id}/removal`)).toEqual({ threads: 2, running: 0, schedules: 1 });
		});
	});

	describe("schedules", () => {
		it("a due schedule of a removed project never starts, while a due one of a kept project does", async () => {
			const { SchedulesService } = await import("../../src/modules/schedules/schedules.service.js");
			const svc = pl.resolve<InstanceType<typeof SchedulesService>>(SchedulesService)!;
			const gone = await project(["completed"]);
			const kept = await project(["completed"]);
			const p = await pl.prisma();
			const due = new Date("2026-07-01T08:00:00Z");
			// The kept schedule's bindings as the scheduler hashes them, so its tick starts a run.
			const freeze = (svc as unknown as { freeze: (db: unknown, s: unknown) => Promise<{ hash: string }> }).freeze.bind(svc);
			for (const w of [gone, kept]) {
				const { hash } = await freeze(p, await p.withRemoved.schedule.findUniqueOrThrow({ where: { id: w.schedule.id } }));
				await p.schedule.update({ where: { id: w.schedule.id }, data: { nextRunAt: due, bindingsHash: hash } });
			}
			await remove(gone.id);

			await svc.evaluate(new Date("2026-07-01T09:00:05Z"));

			const ticks = (scheduleId: string) => p.withRemoved.schedule.findUniqueOrThrow({ where: { id: scheduleId }, include: { ticks: true } });
			expect((await ticks(gone.schedule.id)).ticks).toEqual([]);
			expect((await ticks(gone.schedule.id)).nextRunAt).toEqual(due);
			expect(await p.withRemoved.investigation.count({ where: { scheduleId: gone.schedule.id } })).toBe(0);
			expect((await ticks(kept.schedule.id)).ticks.map((t: { outcome: string }) => t.outcome)).toEqual(["started"]);
			expect(await p.investigation.count({ where: { scheduleId: kept.schedule.id } })).toBe(1);
		});
	});
});

describe("a thread that starts while Remove stops the others", () => {
	it("refuses with 409 {reason: running, running: 1}, names the project, and leaves it shown", async () => {
		const p = await project(["running"]);
		const life = await lifecycle();
		const prisma = await pl.prisma();
		const realEnd = life.endProcesses.bind(life);
		const end = vi.spyOn(life, "endProcesses").mockImplementation(async (ids) => {
			const ended = await realEnd(ids);
			await prisma.investigation.create({
				data: { kind: "chat", status: "pending", title: "late", repositoryId: p.id },
			});
			return ended;
		});
		try {
			const r = await refused(remove(p.id, true));
			expect(r.status).toBe(409);
			expect(r.body).toMatchObject({
				code: "CONFLICT",
				message: `Nothing was removed: a thread started in ${p.folder.split(/[\\/]/).at(-1)} while removing it. Remove it again to stop it.`,
				data: { reason: "running", running: 1 },
			});
		} finally {
			end.mockRestore();
		}
		expect(await removedAt(p.id)).toBeNull();
	});
});
