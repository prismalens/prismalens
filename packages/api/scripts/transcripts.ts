#!/usr/bin/env npx tsx
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// `pnpm sim import` and `pnpm sim replay check` (docs/contributing/replay.md): stored conversations
// into a scratch home as finished threads, each saved for the fake agent to play, and a replayed
// thread's record against the mapping it came from.
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { homeTree } from "@prismalens/config";
import { HARNESS_IDS } from "@prismalens/config/harness";
import type { CanonicalEvent } from "@prismalens/contracts";
import { runMigrations } from "@prismalens/database/migrator";
import {
	loadRecording,
	saveRecordings,
} from "../../../scripts/fakes/replay-player.mjs";
import { fixtureThread } from "../../../scripts/sim/transcripts/fixture.mjs";
import {
	type Recording,
	toRecording,
} from "../../../scripts/sim/transcripts/recording.mjs";
import {
	launchedBy,
	openSource,
	type StoredThread,
} from "../../../scripts/sim/transcripts/source.mjs";
import { clearSeed, seedId } from "./seed-ids.js";
import { comparable, recordingEvents } from "./transcript-events.js";

const SEED = "transcripts";
const threadId = (id: string) => seedId(SEED, id);
const date = (s: string | null | undefined) => (s ? new Date(s) : null);
/** Our agent whose maker the source's name starts with, or null: the thread then names no agent. */
const agentOf = (name: string | null | undefined) =>
	HARNESS_IDS.find((id) => name?.startsWith(id.split("-")[0] ?? id)) ?? null;

/** Refuses the home a person's own PrismaLens uses: an import clears and writes threads. */
export function assertScratch(home: string | undefined): void {
	if (!home) throw new Error("No sim is up. Run `pnpm sim up` first.");
	const real = (p: string) => (existsSync(p) ? realpathSync(p) : resolve(p));
	const own = real(join(homedir(), ".prismalens"));
	const inside = relative(own, real(home));
	if (inside === "" || !/^(\.\.|[A-Za-z]:|\/)/.test(inside))
		throw new Error(`${home} is your own PrismaLens; import into a sim's home`);
}

type Prisma = Awaited<typeof import("@prismalens/database")>["prisma"];

/** One thread's rows: the thread, its events and its sub-agents. */
async function writeThread(
	prisma: Prisma,
	source: StoredThread,
	recording: Recording,
	above: string[],
): Promise<void> {
	const { meta } = source;
	const id = threadId(meta.id);
	const events = recordingEvents(recording, { runId: id });
	const end = recording.replay.at(-1)?.end;
	const failed = typeof end === "object" ? end.error.message : null;
	const at = new Date(events.at(-1)?.ts ?? meta.updatedAt);
	const plan = events.filter((e) => e.kind === "plan").at(-1);
	const root = above.at(-1);
	await prisma.investigation.create({
		data: {
			id,
			kind: "chat",
			status: failed
				? "failed"
				: end === "cancelled"
					? "cancelled"
					: "completed",
			...(end === "end_turn" ? { lastTurnOutcome: "answered" } : {}),
			...(failed ? { error: failed } : {}),
			title: meta.title,
			titleSetBy: "agent",
			harness: agentOf(meta.providerInstanceId),
			model: meta.modelSelection?.model ?? null,
			accessLevel: "full",
			triggerType: "manual",
			autoSettle: "never",
			autoResume: false,
			repositoryId: meta.projectId ? threadId(meta.projectId) : null,
			...(root
				? {
						parentId: threadId(above[0] as string),
						rootId: threadId(root),
						depth: above.length,
						...(meta.lineage?.relationshipToParent === "fork"
							? { role: "fork" }
							: {}),
					}
				: {}),
			...(plan ? { agentPlan: JSON.stringify(plan.entries) } : {}),
			createdAt: new Date(meta.createdAt),
			startedAt: new Date(meta.createdAt),
			completedAt: at,
			lastActivityAt: at,
			lastVisitedAt: date(meta.lastVisitedAt),
			settledAt: date(meta.settledAt),
			archivedAt: date(meta.archivedAt),
			pinnedAt: date(meta.pinnedAt),
		},
	});
	for (let i = 0; i < events.length; i += 500)
		await prisma.investigationEvent.createMany({
			data: events.slice(i, i + 500).map((e) => ({
				investigationId: id,
				seq: e.seq,
				branchId: e.branchId,
				event: JSON.stringify(e),
				createdAt: new Date(e.ts),
			})),
		});
	const started = events.filter(
		(e) => e.kind === "subagent" && e.phase === "started",
	) as Extract<CanonicalEvent, { kind: "subagent" }>[];
	await prisma.subagentSession.createMany({
		data: started.map((s) => {
			const ended = events.find(
				(e) =>
					e.kind === "subagent" &&
					e.sessionId === s.sessionId &&
					e.phase === "state" &&
					e.state !== undefined,
			) as typeof s | undefined;
			return {
				id: threadId(`${meta.id}:${s.sessionId}`),
				investigationId: id,
				sessionId: s.sessionId,
				parentSessionId: s.path.at(-1) ?? null,
				title: s.title ?? "Sub-agent",
				task: s.task ?? s.title ?? "Sub-agent",
				state: ended?.state ?? "completed",
				startedAt: new Date(s.ts),
				endedAt: ended ? new Date(ended.ts) : at,
			};
		}),
	});
}

/** The fixture as a stored thread, so one path writes both. */
function fixtureSource(): StoredThread {
	const source = fixtureThread();
	return { ...source, meta: { ...source.thread, lineage: {} } };
}

async function importThreads(
	prisma: Prisma,
	dir: string,
	opts: { source?: string; threads?: string; latest?: string; all?: boolean },
): Promise<void> {
	const db = opts.source ? openSource(opts.source) : null;
	const picked = db
		? db.threads({
				...(opts.threads ? { ids: opts.threads.split(",") } : {}),
				...(opts.all ? {} : { latest: Number(opts.latest ?? 30) }),
			})
		: [];
	const projects = db?.projects() ?? [];
	for (const p of projects) {
		const row = {
			fullName: String(p.title),
			url: `https://example.invalid/${encodeURIComponent(p.title)}`,
			sourceKind: "url",
		};
		await prisma.repository.upsert({
			where: { id: threadId(p.id) },
			create: { id: threadId(p.id), ...row },
			update: row,
		});
	}
	const known = new Set(projects.map((p) => p.id));
	const metas = new Map(picked.map((m) => [m.id, m]));
	// A parent is written before its children, so launches are read before anything is written.
	const parents = new Map<string, string>();
	for (const m of picked)
		if (metas.has(m.lineage?.parentThreadId))
			parents.set(m.id, m.lineage.parentThreadId);
	for (const m of picked)
		for (const child of launchedBy(db?.read(m) as StoredThread))
			if (metas.has(child) && !parents.has(child)) parents.set(child, m.id);
	const above = (id: string): string[] => {
		const out: string[] = [];
		for (let p = parents.get(id); p; p = parents.get(p)) {
			if (p === id || out.includes(p)) break;
			out.push(p);
		}
		return out;
	};
	const order = picked
		.map((m) => ({ m, up: above(m.id) }))
		.sort((a, b) => a.up.length - b.up.length);
	await clearSeed(prisma, [
		...picked.map((m) => threadId(m.id)),
		threadId(fixtureSource().meta.id),
	]);

	const saved: Recording[] = [];
	const skipped: Record<string, number> = {};
	const write = async (source: StoredThread, up: string[]) => {
		const { recording, skipped: left } = toRecording(source);
		for (const [type, n] of Object.entries(left))
			skipped[type] = (skipped[type] ?? 0) + Number(n);
		await writeThread(prisma, source, recording, up);
		// A thread with no message yet has nothing to play.
		if (!recording.replay.length) return;
		saved.push(recording);
		console.log(
			`${recording.name}  ${threadId(source.meta.id)}  ${recording.replay.length} turns  ${recording.title}`,
		);
	};
	await write(fixtureSource(), []);
	for (const { m, up } of order) {
		const source = db?.read(m) as StoredThread;
		if (!known.has(m.projectId)) source.meta = { ...m, projectId: null };
		await write(source, up);
	}
	saveRecordings(dir, saved);
	db?.close();
	const left = Object.entries(skipped).map(([t, n]) => `${n} ${t}`);
	console.log(
		`imported ${saved.length} threads; items with nothing to show: ${left.join(", ") || "none"}`,
	);
}

/** True when the thread's stored transcript is the one its recording maps to. */
async function check(
	prisma: Prisma,
	dir: string,
	thread: string,
	name: string,
): Promise<boolean> {
	const recording = loadRecording(dir, name);
	if (!recording) throw new Error(`no recording ${name}`);
	const rows = await prisma.investigationEvent.findMany({
		where: { investigationId: thread },
		orderBy: { ordinal: "asc" },
		select: { event: true },
	});
	const got = comparable(rows.map((r) => JSON.parse(r.event)));
	const want = comparable(recordingEvents(recording, { runId: thread }));
	const at = want.findIndex(
		(w, i) => JSON.stringify(w) !== JSON.stringify(got[i]),
	);
	if (at === -1 && got.length === want.length) {
		console.log(`same: ${thread} stored the ${want.length} events of ${name}`);
		return true;
	}
	const i = at === -1 ? want.length : at;
	const show = (e: unknown) => JSON.stringify(e)?.slice(0, 300) ?? "nothing";
	console.log(
		`different: ${thread} stored ${got.length} events, ${name} maps to ${want.length}; first at ${i}\n  stored: ${show(got[i])}\n  mapped: ${show(want[i])}`,
	);
	return false;
}

async function main(): Promise<void> {
	const { values, positionals } = parseArgs({
		allowPositionals: true,
		options: {
			source: { type: "string" },
			threads: { type: "string" },
			latest: { type: "string" },
			all: { type: "boolean" },
			"state-dir": { type: "string" },
		},
	});
	assertScratch(process.env.PRISMALENS_HOME);
	const dir = values["state-dir"];
	if (!dir) throw new Error("--state-dir names the fake agent's state");
	await runMigrations({ databaseFile: homeTree.database(), log: () => {} });
	const { prisma } = await import("@prismalens/database");
	const [cmd, ...rest] = positionals;
	if (cmd === "import") await importThreads(prisma, dir, values);
	else if (cmd === "check") {
		for (const pair of rest) {
			const [thread, name] = pair.split("=") as [string, string];
			if (!(await check(prisma, dir, thread, name))) process.exitCode = 1;
		}
	} else throw new Error(`no command ${cmd}`);
	await prisma.$disconnect();
}

if (import.meta.filename === process.argv[1])
	main().catch((err) => {
		console.error(err instanceof Error ? err.message : err);
		process.exit(1);
	});
