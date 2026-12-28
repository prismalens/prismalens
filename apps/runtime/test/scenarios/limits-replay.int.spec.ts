// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The reference organizer's 13 days (#1334 L10), all through the product: the thread, the
 * person's messages and the PR links and subscriptions through its routes; crons and wakes
 * through the services behind `pl_cron_create` and `pl_wakeup_schedule`; PR updates from a fake
 * GitHub through the subscription poll; every admitted turn run by the fake agent. Time is a
 * fake `Date` that jumps to the next due instant (`Replay`), so only the turns cost real time.
 */
import { partsOf } from "@prismalens/contracts";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
	FakeCodeHost,
	type HostEvent,
} from "../../src/modules/threads/code-hosts/__fixtures__/fake-code-host.js";
import { Replay, type ReplayAction } from "./support/replay.js";
import { ScenarioApp } from "./support/scenario-app.js";
import { threadPath } from "@prismalens/contracts/thread-paths";

vi.setConfig({ testTimeout: 7_900_000 }); // 3x the slowest, 2,635 s on a busy Windows laptop (#1154)

const pl = new ScenarioApp();
const host = new FakeCodeHost();
const MIN = 60_000;
const SLOT = 30 * MIN;
const DAY = 24 * 60 * MIN;
const DAYS = 13;
const START = Date.parse("2027-01-04T00:00:00.000Z");
/** Past the 13 days, so the last one-shot (90 minutes after its re-time) comes due. */
const END = START + DAYS * DAY + 2 * 60 * MIN;
const SLOTS = (DAYS * DAY) / SLOT;
const ONE_SHOTS = 202;
const PEAK_DAY = 6;
const PR_UPDATES_ON_PEAK = 180;
const PR_UPDATES_PER_DAY = 32;
const LANES = 6;
const CRONS = [
	["*/30 * * * *", "Run the slot check"],
	["10 */2 * * *", "Sweep the open lanes"],
	["0 */5 * * *", "/compact"],
] as const;

/** How many of `total`, spread evenly over `steps`, land on step `i`. */
const share = (i: number, total: number, steps: number) =>
	Math.floor(((i + 1) * total) / steps) - Math.floor((i * total) / steps);

/** The minutes after START, up to END, that a schedule matches in the host's time zone. */
const fires = (matches: (at: Date) => boolean) =>
	Array.from({ length: (END - START) / MIN }, (_, i) => new Date(START + (i + 1) * MIN)).filter(matches)
		.length;

/**
 * A day's PR updates in bursts of up to four, 40 s apart, on the lanes in turn: the reference
 * thread had 180 of 418 updates within 5 minutes of the one before on the same PR.
 */
function prUpdates(urls: string[]): HostEvent[] {
	const out: HostEvent[] = [];
	for (let day = 0; day < DAYS; day++) {
		const total = day === PEAK_DAY ? PR_UPDATES_ON_PEAK : PR_UPDATES_PER_DAY;
		const bursts = Math.ceil(total / 4);
		let made = 0;
		for (let b = 0; b < bursts; b++) {
			const pr = urls[(day + b) % urls.length];
			const at = START + day * DAY + Math.floor(((b + 0.5) * DAY) / bursts) + 7 * MIN;
			for (let k = 0; k < 4 && made < total; k++, made++) {
				const when = at + k * 40_000;
				const n = out.length + 1;
				out.push(
					n % 3 === 0
						? { at: when, pr, kind: "review", login: "reviewer", state: "COMMENTED", body: `Review ${n}` }
						: n % 3 === 1
							? { at: when, pr, kind: "comment", login: "reviewer", body: `Update ${n}` }
							: { at: when, pr, kind: "review_comment", login: "reviewer", body: `Note ${n}`, path: "src/app.ts", line: n },
				);
			}
		}
	}
	return out;
}

beforeAll(async () => {
	vi.stubGlobal("fetch", host.fetch(globalThis.fetch));
	// Without an env token each poll asks the machine's own git credential helper.
	vi.stubEnv("GH_TOKEN", "fake-host-token");
	vi.stubEnv("GITHUB_TOKEN", "");
	await pl.boot();
}, 60_000);

afterAll(async () => {
	vi.useRealTimers();
	await pl.dispose();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

describe("the reference schedule set over 13 days (#1334 L10)", () => {
	it("is never paused or refused while the person writes weekly, and delivers every fire, wake and PR update once", async () => {
		// Imported here: app code read before `ScenarioApp` would open the real workspace.
		const { CronService } = await import("../../src/modules/cron/cron.service.js");
		const { ThreadWatchesService } = await import("../../src/modules/threads/thread-watches.service.js");
		const prisma = await pl.prisma();
		const cron = pl.resolve<InstanceType<typeof CronService>>(CronService)!;
		const watches = pl.resolve<InstanceType<typeof ThreadWatchesService>>(ThreadWatchesService)!;
		const replay = new Replay(pl, host, START);
		const began = performance.now();

		// A repository on GitHub, so its PRs can be linked.
		const repo = join(pl.workspace, "repo-shop");
		mkdirSync(repo);
		writeFileSync(join(repo, "README.md"), "# shop\n");
		const git = (...args: string[]) =>
			execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo });
		git("init", "-q", "-b", "main");
		git("remote", "add", "origin", "https://github.com/acme/shop.git");
		git("add", ".");
		git("commit", "-q", "-m", "init");
		await pl.api("/repositories/source", { method: "POST", body: { source: repo } });

		await replay.begin();
		const { threadId: id } = await pl.api<{ threadId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text: "Run the organizer" },
		});
		const threads = [id];
		const say = async (text: string) => {
			await pl.api(`${threadPath(id)}/messages`, { method: "POST", body: { text, mode: "queue" } });
		};
		await replay.idle(threads);
		await say("Keep it running");
		await replay.idle(threads);

		const urls = Array.from({ length: LANES }, (_, i) =>
			host.open({
				repo: "acme/shop",
				number: 100 + i,
				title: `Lane ${i + 1}`,
				author: "lane-bot",
				headRef: `lane-${i + 1}`,
				headSha: String(i + 1).repeat(40),
			}),
		);
		for (const url of urls) {
			const pr = await pl.api<{ id: string }>(`/threads/${id}/pull-requests`, { method: "POST", body: { url } });
			await pl.api(`/threads/${id}/pr-subscriptions`, { method: "POST", body: { prId: pr.id } });
		}
		const updates = prUpdates(urls);
		host.schedule(updates);

		const refusals: unknown[] = [];
		for (const [schedule, prompt] of CRONS) {
			const made = await cron.create(id, { schedule, prompt, recurring: true });
			if ("error" in made) refusals.push(made);
		}
		expect(refusals).toEqual([]);

		const actions: ReplayAction[] = [];
		const wakeTimes: { actual: string; expected: string }[] = [];
		// The person writes on days 6 and 12: never 7 days apart.
		for (const day of [6, 12])
			actions.push({ at: START + day * DAY, run: () => say(`Still here on day ${day}`) });
		let retimes = 0;
		for (let slot = 0; slot < SLOTS; slot++)
			for (let n = share(slot, ONE_SHOTS, SLOTS); n > 0; n--)
				actions.push({
					at: START + (slot + 1) * SLOT,
					run: async () => {
						const answer = await watches.wakeup(id, 5400, `re-time ${++retimes}`);
						if ("error" in answer) refusals.push(answer);
						else wakeTimes.push({
							actual: answer.at,
							expected: new Date(replay.at + 5_400_000).toISOString(),
						});
					},
				});
		// Printed as it runs, so a run cut off by the job's time limit shows whether it was still moving.
		for (let day = 1; day <= DAYS; day++)
			actions.push({
				at: START + day * DAY,
				run: async () => {
					const elapsed = Math.round((performance.now() - began) / 1000);
					console.log(`limits-replay day ${day}/${DAYS}: ${replay.turns} wake turns, ${elapsed} s`);
				},
			});
		await replay.until(END, actions, threads);

		const seconds = Math.round((performance.now() - began) / 1000);
		const states = await prisma.threadWake.groupBy({
			by: ["kind", "state"],
			where: { threadId: id },
			_count: true,
		});
		const count = (kind: string, state: string) =>
			states.find((s) => s.kind === kind && s.state === state)?._count ?? 0;
		console.log(
			`PROOF limits-replay ${DAYS} days, ${replay.turns} wake turns in ${seconds} s real time; done wakes cron=${count("cron", "done")} agent=${count("agent", "done")} pr_status=${count("pr_status", "done")}`,
		);

		expect(refusals).toEqual([]);
		expect(wakeTimes.map(({ actual }) => actual)).toEqual(wakeTimes.map(({ expected }) => expected));
		expect([retimes, host.applied.length]).toEqual([ONE_SHOTS, 564]);
		const row = await prisma.thread.findUniqueOrThrow({ where: { id } });
		expect(row.autoPause).toBeNull();
		expect(
			await prisma.threadEvent.count({
				where: { threadId: id, event: { contains: '"kind":"auto_paused"' } },
			}),
		).toBe(0);

		// Each cron's fires reached the agent, one per matching minute.
		const said = (
			await prisma.threadEvent.findMany({
				where: { threadId: id, event: { contains: '"kind":"operator_message"' } },
				select: { event: true },
			})
		).flatMap((e) => partsOf(JSON.parse(e.event)));
		const fired = (prompt: string) =>
			said.filter((p) => p.origin.kind === "schedule" && p.origin.name === prompt && p.text === prompt).length;
		expect(CRONS.map(([, prompt]) => fired(prompt))).toEqual([
			fires((t) => t.getMinutes() % 30 === 0),
			fires((t) => t.getMinutes() === 10 && t.getHours() % 2 === 0),
			fires((t) => t.getMinutes() === 0 && t.getHours() % 5 === 0),
		]);
		expect([count("cron", "pending"), count("cron", "skipped")]).toEqual([0, 0]);
		const jobs = await prisma.cronJob.findMany({ where: { threadId: id }, orderBy: { createdAt: "asc" } });
		expect(jobs.map((j) => [j.prompt, j.skipped])).toEqual(CRONS.map(([, prompt]) => [prompt, 0]));

		// Every one-shot was accepted; a re-time replaces the pending one, and the last one fired.
		expect([count("agent", "done") + count("agent", "cancelled"), count("agent", "pending"), count("agent", "skipped")]).toEqual([
			ONE_SHOTS,
			0,
			0,
		]);
		const last = await prisma.threadWake.findFirstOrThrow({
			where: { threadId: id, kind: "agent", reason: { endsWith: `re-time ${ONE_SHOTS}` } },
		});
		expect(last.state).toBe("done");

		// Every PR update the host made was delivered once, and nothing is left waiting.
		const deliveries = await prisma.prDelivery.findMany({
			where: { threadId: id },
			select: { dedupeKey: true, state: true },
			orderBy: { dedupeKey: "asc" },
		});
		const prefix = { comment: "ic", review_comment: "rc", review: "rv" } as Record<string, string>;
		expect(deliveries).toEqual(
			host.applied
				.map((e) => ({ dedupeKey: `${prefix[e.kind]}:${e.id}`, state: "delivered" }))
				.sort((a, b) => (a.dedupeKey < b.dedupeKey ? -1 : 1)),
		);
		expect([count("pr_status", "pending"), count("pr_status", "skipped")]).toEqual([0, 0]);
	});
});
