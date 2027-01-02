// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** An in-memory disk behind `ProbeIo` for the project-import tests (#1239): logs every path opened. */
import type { Stats } from "node:fs";
import { posix, win32 } from "node:path";
import {
	AGENT_REGISTRY,
	type AgentId,
	type HistoryResult,
} from "@prismalens/agent-host/registry";
import type { OpGate } from "../gate.js";
import type { ProbeIo } from "../probe.js";
import type { ReaderRun, ScanAgent, ScanDeps } from "../scan.js";

type Node =
	| { kind: "dir"; name: string }
	| { kind: "file"; name: string; text: string }
	| { kind: "link"; name: string; target: string };

const err = (code: string, p: string) =>
	Object.assign(new Error(`${code}: ${p}`), { code });

const stats = (n: Node): Stats =>
	({
		isFile: () => n.kind === "file",
		isDirectory: () => n.kind === "dir",
		isSymbolicLink: () => n.kind === "link",
		mtimeMs: 0,
		size: n.kind === "file" ? n.text.length : 0,
	}) as unknown as Stats;

export class FakeDisk {
	readonly P: typeof posix;
	readonly nodes = new Map<string, Node>();
	readonly calls: { op: string; path: string }[] = [];
	private readonly stalls = new Map<
		string,
		{ wait: Promise<void>; release: () => void }
	>();

	constructor(readonly os: "posix" | "win32" = "posix") {
		this.P = os === "win32" ? win32 : posix;
		this.dir(this.os === "win32" ? "C:\\" : "/");
	}

	private key(p: string) {
		const n = this.P.resolve(p);
		return this.os === "win32" ? n.toLowerCase() : n;
	}

	private put(p: string, node: Node): this {
		const full = this.P.resolve(p);
		const parent = this.P.dirname(full);
		if (parent !== full && !this.nodes.has(this.key(parent))) this.dir(parent);
		this.nodes.set(this.key(full), { ...node, name: full });
		return this;
	}

	dir(p: string) {
		return this.put(p, { kind: "dir", name: p });
	}
	file(p: string, text: string) {
		return this.put(p, { kind: "file", name: p, text });
	}
	link(p: string, target: string) {
		return this.put(p, { kind: "link", name: p, target });
	}

	/** A git checkout at `dir` whose config sets the given remotes and extra lines. */
	repo(dir: string, remotes: Record<string, string> = {}, extra = "") {
		const J = this.P.join;
		const cfg = Object.entries(remotes)
			.map(
				([n, u]) =>
					`[remote "${n}"]\n\turl = ${u}\n\tfetch = +refs/heads/*:refs/remotes/${n}/*\n`,
			)
			.join("");
		this.file(J(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
		this.file(
			J(dir, ".git", "config"),
			`[core]\n\trepositoryformatversion = 0\n${extra}${cfg}`,
		);
		return this;
	}

	/** A linked worktree at `wt` of the repository whose git dir is `gitDir`. */
	worktree(gitDir: string, wt: string) {
		const J = this.P.join;
		const name = this.P.basename(wt);
		const admin = J(gitDir, "worktrees", name);
		this.file(J(wt, ".git"), `gitdir: ${admin}\n`);
		this.file(J(admin, "commondir"), `..${this.P.sep}..\n`);
		this.file(J(admin, "gitdir"), `${J(wt, ".git")}\n`);
		this.file(J(admin, "HEAD"), "ref: refs/heads/wt\n");
		return this;
	}

	/** Makes every read of `p` hang until the returned release is called. */
	stall(p: string): () => void {
		let release!: () => void;
		const wait = new Promise<void>((r) => {
			release = r;
		});
		this.stalls.set(this.key(p), { wait, release });
		return release;
	}

	/** Whether any read touched `p` or a path under it. */
	touched(p: string): boolean {
		const k = this.key(p);
		const sep = this.P.sep;
		return this.calls.some((c) => {
			const ck = this.os === "win32" ? c.path.toLowerCase() : c.path;
			return (
				ck === k || ck.startsWith(k.endsWith(sep) ? k : k + sep) || c.path === p
			);
		});
	}

	private async gate(op: string, p: string) {
		this.calls.push({ op, path: p });
		const s = this.stalls.get(this.key(p));
		if (s) await s.wait;
	}

	private resolveReal(p: string, hops = 0): string {
		if (hops > 40) throw err("ELOOP", p);
		const full = this.P.resolve(p);
		const { root } = this.P.parse(full);
		const parts = full.slice(root.length).split(this.P.sep).filter(Boolean);
		let cur = this.nodes.get(this.key(root))?.name ?? root;
		for (let i = 0; i < parts.length; i++) {
			const next = this.P.join(cur, parts[i] as string);
			const n = this.nodes.get(this.key(next));
			if (!n) throw err("ENOENT", p);
			if (n.kind === "link") {
				const target = this.P.resolve(this.P.dirname(next), n.target);
				return this.resolveReal(
					this.P.join(target, ...parts.slice(i + 1)),
					hops + 1,
				);
			}
			cur = n.name;
		}
		return cur;
	}

	readonly io: ProbeIo = {
		lstat: async (p) => {
			await this.gate("lstat", p);
			const n = this.nodes.get(this.key(p));
			if (!n) throw err("ENOENT", p);
			return stats(n);
		},
		readlink: async (p) => {
			await this.gate("readlink", p);
			const n = this.nodes.get(this.key(p));
			if (!n) throw err("ENOENT", p);
			if (n.kind !== "link") throw err("EINVAL", p);
			return n.target;
		},
		readFile: async (p) => {
			await this.gate("readFile", p);
			const n = this.nodes.get(this.key(p));
			if (!n) throw err("ENOENT", p);
			if (n.kind === "dir") throw err("EISDIR", p);
			if (n.kind === "link") return this.io.readFile(this.resolveReal(p));
			return Buffer.from(n.text);
		},
		realpath: async (p) => {
			await this.gate("realpath", p);
			return this.resolveReal(p);
		},
	};
}

export const NOW = Date.UTC(2026, 10, 24, 12);
export const DAY = 86_400_000;

export const row = (path: string, lastUsed: number | null, sessions = 1) => ({
	path,
	lastUsed,
	sessions,
});
export const found = (...rows: ReturnType<typeof row>[]): HistoryResult => ({
	status: { state: "found" },
	rows,
});

/** A reader that answers at once. */
export const answered = (res: HistoryResult): ReaderRun => ({
	result: Promise.resolve(res),
	stop: () => {},
	exited: Promise.resolve(),
});

export const LINUX_MOUNTS = [
	"22 1 8:1 / / rw,relatime - ext4 /dev/sda1 rw",
	"30 22 0:40 / /mnt/nfs rw - nfs4 server:/export rw,vers=4.2",
].join("\n");

export const VOLUMES_C_FIXED = JSON.stringify([
	{ DriveLetter: "C", DriveType: "Fixed" },
	{ DriveLetter: "F", DriveType: "Removable" },
]);

/** `VOLUMES_C_FIXED` plus, as Fixed, the drive `realDir` lives on: TEMP may sit off C: (CI runners use D:). */
export const volumesFixedFor = (realDir: string): string => {
	const letter = /^([A-Za-z]):/.exec(realDir)?.[1]?.toUpperCase();
	const vols = JSON.parse(VOLUMES_C_FIXED) as {
		DriveLetter: string;
		DriveType: string;
	}[];
	if (!letter) return VOLUMES_C_FIXED;
	if (letter === "Z" || letter === "F")
		throw new Error(
			`fixture root on drive ${letter} breaks the Z:/F: refusal fixtures`,
		);
	if (!vols.some((v) => v.DriveLetter === letter))
		vols.push({ DriveLetter: letter, DriveType: "Fixed" });
	return JSON.stringify(vols);
};

/** The scan's agents for `ids`, named as the agent registry names them. */
export const scanAgents = (ids: readonly AgentId[]): ScanAgent[] =>
	ids.map((id) => ({ id, name: AGENT_REGISTRY[id].label }));

export const scanDepsFor =
	(agents: readonly ScanAgent[]) =>
	(
		disk: FakeDisk,
		readers: Record<string, HistoryResult | ((gate: OpGate) => ReaderRun)>,
		over: Partial<ScanDeps> = {},
	): ScanDeps => {
		const win = disk.os === "win32";
		return {
			platform: win ? "win32" : "linux",
			env: win
				? { SystemDrive: "C:", APPDATA: "C:\\Users\\u\\AppData\\Roaming" }
				: {},
			home: win ? "C:\\Users\\u" : "/home/u",
			tmpdir: win ? "C:\\Users\\u\\AppData\\Local\\Temp" : "/tmp",
			dataDir: win ? "C:\\Users\\u\\.prismalens" : "/home/u/.prismalens",
			agents,
			runRoots: () => [],
			startReader: (agent, gate) => {
				const r = readers[agent.id] ?? {
					status: { state: "not-installed" },
					rows: [],
				};
				return typeof r === "function" ? r(gate) : answered(r);
			},
			listVolumes: async () => (win ? VOLUMES_C_FIXED : null),
			readMountinfo: async () => (win ? null : LINUX_MOUNTS),
			io: disk.io,
			now: () => NOW,
			...over,
		};
	};
