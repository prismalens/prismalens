// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { Injectable } from "@nestjs/common";
import { historyRows } from "@prismalens/agent-host/registry";
import type { ProjectImportResult, ProjectImportScan } from "@prismalens/wire";
import { worktreeRoots } from "../../../agents/harness/run-worktree.js";
import * as clock from "../../../host/clock.js";
import { getAppDataDir } from "../../../host/config/index.js";
import { Logger } from "../../../host/logger/index.js";
import type { Repository } from "../../../store/index.js";
import { PrismaService } from "../../../store/prisma/prisma.service.js";
import { RepositoriesService } from "../repositories.service.js";
import { OpGate } from "./gate.js";
import {
	gitFacts,
	nodeProbeIo,
	ProbeDrop,
	type ProbeEnv,
	walkLocal,
} from "./probe.js";
import { remoteKey } from "./remote-match.js";
import {
	exclusions,
	listVolumes,
	localContext,
	ProjectScanner,
	readMountinfo,
	type ScanDeps,
	workerReader,
} from "./scan.js";

const DISMISSED_KEY = "projects.import.dismissed";
/** Each committed path's walk and git reads, like one scan's. */
const COMMIT_PROBE_MS = 5_000;
const CONTEXT_FRESH_MS = 10 * 60_000;

const DROP_REASON: Record<string, string> = {
	"other-drive":
		"This folder is on a network or removable drive. Add it by hand.",
	gone: "This folder is gone.",
	timeout: "The folder did not answer in time.",
	excluded: "This folder can't be a project.",
};

/** Saved projects, as the two keys a candidate matches on. */
interface Saved {
	folders: Map<string, string>;
	remotes: Map<string, string>;
	/** A folder's comparison key: git stores `C:/x` where the walk gives `C:\x`. */
	key: (p: string) => string;
}

/** The same folder written either way on Windows; case is kept, since a folder may be case-sensitive. */
export function folderKey(p: string, platform: NodeJS.Platform): string {
	if (platform !== "win32") return path.posix.normalize(p);
	return path.win32
		.normalize(p)
		.replace(/^[a-z]:/, (d) => d.toUpperCase())
		.replace(/(.)\\+$/, "$1");
}

/** First-run import from the agents' history (#1239): scan, commit and the card's setting. */
@Injectable()
export class ProjectImportService {
	private readonly logger = new Logger(ProjectImportService.name);
	readonly deps: ScanDeps;
	private readonly scanner: ProjectScanner;

	constructor(
		private readonly prisma: PrismaService,
		private readonly repositories: RepositoriesService,
	) {
		const env = { ...process.env };
		const home = homedir();
		this.deps = {
			platform: process.platform,
			env,
			home,
			tmpdir: tmpdir(),
			dataDir: getAppDataDir(),
			agents: historyRows().map((r) => ({ id: r.id, name: r.label })),
			runRoots: worktreeRoots,
			startReader: workerReader({ env, home, platform: process.platform }),
			listVolumes,
			readMountinfo,
			io: nodeProbeIo,
			now: () => clock.now(),
		};
		this.scanner = new ProjectScanner(this.deps);
	}

	/** The agents a scan reads, from the rows with a history reader. */
	agents(): { id: string; name: string }[] {
		return this.deps.agents.map((a) => ({ id: a.id, name: a.name }));
	}

	/** First run's screen is done: skipped or finished, or never needed because projects came first. */
	async dismissed(): Promise<boolean> {
		const row = await this.prisma.setting.findUnique({
			where: { key: DISMISSED_KEY },
		});
		if (row) return row.value === "true";
		return (await this.prisma.repository.count()) > 0;
	}

	async setDismissed(dismissed: boolean): Promise<void> {
		const value = dismissed ? "true" : "false";
		await this.prisma.setting.upsert({
			where: { key: DISMISSED_KEY },
			create: { key: DISMISSED_KEY, value, type: "boolean" },
			update: { value },
		});
	}

	private async saved(): Promise<Saved> {
		const rows: Pick<Repository, "id" | "sourceKind" | "url" | "subPath">[] =
			await this.prisma.repository.findMany({
				select: { id: true, sourceKind: true, url: true, subPath: true },
			});
		const key = (p: string) => folderKey(p, this.deps.platform);
		const folders = new Map<string, string>();
		const remotes = new Map<string, string>();
		for (const r of rows) {
			if (r.sourceKind === "folder") {
				if (!r.subPath) folders.set(key(r.url), r.id);
			} else {
				const key = remoteKey(r.url);
				if (key) remotes.set(key, r.id);
			}
		}
		return { folders, remotes, key };
	}

	private static match(
		saved: Saved,
		c: { path: string; remote: string | null },
	): string | null {
		const byFolder = saved.folders.get(saved.key(c.path));
		if (byFolder) return byFolder;
		const key = remoteKey(c.remote);
		return key ? (saved.remotes.get(key) ?? null) : null;
	}

	async scan(): Promise<ProjectImportScan> {
		const saved = await this.saved();
		const result = await this.scanner.scan(
			(c) => ProjectImportService.match(saved, c) !== null,
		);
		// The agent id, its state and a code: never a path, a folder name or a remote.
		for (const a of result.agents)
			this.logger.info(
				`import scan: ${a.agent} ${a.state}${a.reason ? ` (${a.reason})` : ""}, ${a.found} found`,
			);
		return result;
	}

	/**
	 * Each submitted path classified and walked again (the client sends them), re-checked
	 * against the projects saved now, then added exactly as Add project adds a folder.
	 */
	async commit(paths: readonly string[]): Promise<ProjectImportResult> {
		const env = await this.probeEnv();
		const results: ProjectImportResult["results"] = [];
		for (const p of paths) {
			env.deadline = clock.now() + COMMIT_PROBE_MS;
			try {
				const walked = await walkLocal(env, p, "dir");
				if (env.excluded(walked)) throw new ProbeDrop("excluded");
				const facts = await gitFacts(env, walked);
				const matched = ProjectImportService.match(await this.saved(), {
					path: walked,
					remote: facts.remote,
				});
				if (matched) {
					results.push({
						path: p,
						outcome: "already-added",
						repositoryId: matched,
					});
					continue;
				}
				const repo = await this.repositories.addSource({ source: walked });
				results.push({ path: p, outcome: "added", repositoryId: repo.id });
			} catch (err) {
				const reason =
					err instanceof ProbeDrop
						? (DROP_REASON[err.why] ?? "This folder could not be read.")
						: err instanceof Error
							? err.message
							: "This folder could not be added.";
				results.push({
					path: p,
					outcome: "failed",
					repositoryId: null,
					reason,
				});
			}
		}
		const tally = (o: string) => results.filter((r) => r.outcome === o).length;
		this.logger.info(
			`import commit: ${tally("added")} added, ${tally("already-added")} already added, ${tally("failed")} failed`,
		);
		return { results };
	}

	/** A commit's classification: the last scan's drive list when fresh, else a new one. */
	private async probeEnv(): Promise<ProbeEnv> {
		const d = this.deps;
		const P = d.platform === "win32" ? path.win32 : path.posix;
		const last = this.scanner.lastContext;
		const ctx =
			last && clock.now() - last.at < CONTEXT_FRESH_MS
				? last.ctx
				: await localContext(
						d,
						new OpGate(),
						() => {},
						clock.now() + COMMIT_PROBE_MS,
					);
		const excluded = await exclusions(d, P);
		return {
			ctx,
			gate: new OpGate(),
			io: d.io,
			track: () => {},
			deadline: clock.now() + COMMIT_PROBE_MS,
			excluded: excluded.has,
			pathApi: P,
			memo: new Map(),
		};
	}
}
