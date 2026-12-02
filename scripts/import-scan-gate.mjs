#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The import scan's "nothing leaves the machine" gate (#1239 (d) 5), Linux only. Boots the built
 * API in a fresh workspace over a fixture home holding every history reader's store, attaches
 * `strace -f -yy` once health is green, and runs a scan, then a commit, each under its own trace.
 * `scripts/lib/strace-verdict.mjs` rules on each trace.
 *
 *   node scripts/import-scan-gate.mjs                   the gate: exits 1 on any violation
 *   node scripts/import-scan-gate.mjs --control <name>  a broken build that must be caught:
 *     connect  the reader opens a socket and connects out
 *     send     the scan writes to a non-loopback socket opened before the trace attached
 *     open     the reader opens a file outside the allowed roots
 *   A control patches the built API, runs the scan and exits 0 only when the gate names it.
 *
 * Fixtures go under IMPORT_SCAN_DIR, else RUNNER_TEMP: not under the OS temp folder, which the scan skips.
 */
import { execFileSync, spawn } from "node:child_process";
import {
	closeSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	openSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { straceVerdict } from "./lib/strace-verdict.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const API = join(REPO, "packages/api");
const DIST = join(API, "dist/src/modules/repositories/import");
const BOOT_TIMEOUT_MS = 120_000;
const REQUEST_TIMEOUT_MS = 30_000;
/** TEST-NET-1 (RFC 5737): routable syntax, never a real host. */
const OUTSIDE_HOST = "192.0.2.1";

const AGENTS = [
	"claude-code",
	"codex",
	"opencode",
	"gemini",
	"antigravity",
	"copilot",
	"goose",
];

/** @param {string} msg */
const log = (msg) => console.log(`[import-scan-gate] ${msg}`);

/** @param {string} msg @returns {never} */
function die(msg) {
	console.error(`::error::${msg}`);
	process.exit(1);
}

/** @param {string[]} argv */
function parseArgs(argv) {
	const i = argv.indexOf("--control");
	const control = i >= 0 ? argv[i + 1] : undefined;
	if (control !== undefined && !["connect", "send", "open"].includes(control))
		die(`--control takes connect, send or open, not ${control}`);
	return { control };
}

/** A free loopback port. */
function freePort() {
	return new Promise((res, rej) => {
		const s = createServer();
		s.once("error", rej);
		s.listen(0, "127.0.0.1", () => {
			const addr = s.address();
			s.close(() => res(typeof addr === "object" && addr ? addr.port : 0));
		});
	});
}

/** @param {string} cwd @param {string[]} args */
const git = (cwd, ...args) =>
	execFileSync("git", args, {
		cwd,
		stdio: "pipe",
		env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", HOME: cwd },
	});

/**
 * One git project per agent and the store each agent keeps naming it, in the Linux layout.
 * @param {string} root
 */
function seedFixture(root) {
	const home = join(root, "home");
	const projects = join(root, "projects");
	/** @type {Record<string, string>} */
	const dir = {};
	for (const a of AGENTS) {
		const d = join(projects, a);
		mkdirSync(d, { recursive: true });
		git(d, "init", "-q", "-b", "main");
		git(
			d,
			"-c",
			"user.email=t@t",
			"-c",
			"user.name=t",
			"commit",
			"-q",
			"--allow-empty",
			"-m",
			"init",
		);
		git(d, "remote", "add", "origin", `https://git.example/fixture/${a}.git`);
		dir[a] = d;
	}
	const inHome = (/** @type {string[]} */ ...p) => join(home, ...p);
	const file = (/** @type {string} */ p, /** @type {string} */ text) => {
		mkdirSync(dirname(p), { recursive: true });
		writeFileSync(p, text);
	};
	const db = (/** @type {string} */ p, /** @type {string[]} */ sql) => {
		mkdirSync(dirname(p), { recursive: true });
		const d = new DatabaseSync(p);
		for (const s of sql) d.exec(s);
		d.close();
	};
	const line = (/** @type {unknown} */ o) => `${JSON.stringify(o)}\n`;
	const q = (/** @type {string} */ s) => `'${s.replace(/'/g, "''")}'`;
	const now = Date.now();
	const iso = new Date(now - 86_400_000).toISOString();

	file(
		inHome(".claude", "projects", "bucket-a", "s1.jsonl"),
		line({ type: "summary" }) + line({ type: "user", cwd: dir["claude-code"] }),
	);
	file(
		inHome(".codex", "sessions", "2026", "12", "01", "rollout-a.jsonl"),
		line({
			type: "session_meta",
			payload: { cwd: dir.codex, id: "t", originator: "codex" },
		}),
	);
	db(inHome(".local", "share", "opencode", "opencode.db"), [
		"CREATE TABLE `project` (`id` text PRIMARY KEY, `worktree` text NOT NULL, `vcs` text, `name` text, `time_created` integer NOT NULL, `time_updated` integer NOT NULL, `sandboxes` text NOT NULL, `time_archived` integer)",
		"CREATE TABLE `session` (`id` text PRIMARY KEY, `project_id` text NOT NULL, `parent_id` text, `slug` text NOT NULL, `directory` text NOT NULL, `title` text NOT NULL, `version` text NOT NULL, `time_created` integer NOT NULL, `time_updated` integer NOT NULL, `time_archived` integer)",
		`INSERT INTO project VALUES ('p1', ${q(dir.opencode ?? "")}, 'git', NULL, 1, ${now}, '[]', NULL)`,
		`INSERT INTO session VALUES ('s1', 'p1', NULL, 'slug', ${q(dir.opencode ?? "")}, 't', '1', 1, ${now}, NULL)`,
	]);
	file(
		inHome(".gemini", "projects.json"),
		JSON.stringify({ projects: { [dir.gemini ?? ""]: "gem" } }),
	);
	file(inHome(".gemini", "tmp", "gem", "chats", "session-1.json"), "{}");
	db(inHome(".gemini", "antigravity", "conversation_summaries.db"), [
		"CREATE TABLE `conversation_summaries` (`conversation_id` text PRIMARY KEY, `title` text NOT NULL DEFAULT '', `last_modified_time` datetime NOT NULL, `workspace_uris` text NOT NULL, `last_user_input_time` datetime NOT NULL)",
		`INSERT INTO conversation_summaries VALUES ('a1', 't', ${q(iso)}, ${q(JSON.stringify([`file://${dir.antigravity}`]))}, ${q(iso)})`,
	]);
	db(inHome(".copilot", "session-store.db"), [
		"CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT, repository TEXT, host_type TEXT, branch TEXT, summary TEXT, created_at TEXT, updated_at TEXT)",
		`INSERT INTO sessions VALUES ('c1', ${q(dir.copilot ?? "")}, NULL, NULL, NULL, 'x', ${q(iso)}, ${q(iso)})`,
	]);
	db(inHome(".local", "share", "goose", "sessions", "sessions.db"), [
		"CREATE TABLE sessions (id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', working_dir TEXT NOT NULL, created_at TIMESTAMP, updated_at TIMESTAMP, archived_at TIMESTAMP, project_id TEXT)",
		`INSERT INTO sessions (id, working_dir, created_at, updated_at, archived_at) VALUES ('g1', ${q(dir.goose ?? "")}, ${q(iso)}, ${q(iso)}, NULL)`,
	]);
	return { home, projects, dir };
}

/**
 * Patches the built API into a broken build; returns how to restore it. Each anchor must occur
 * exactly once, so a control can never pass by patching nothing.
 * @param {string} control
 * @param {string} outsideFile
 */
function breakBuild(control, outsideFile) {
	const worker = join(DIST, "reader-worker.js");
	const scan = join(DIST, "scan.js");
	/** @type {[string, RegExp, (m: string) => string][]} */
	const edits =
		control === "connect"
			? [
					[
						worker,
						/async function main\(\) \{/,
						(m) =>
							`${m} await new Promise((r) => { process.getBuiltinModule("node:net").connect(9, ${JSON.stringify(OUTSIDE_HOST)}).on("error", r); setTimeout(r, 300); });`,
					],
				]
			: control === "open"
				? [
						[
							worker,
							/async function main\(\) \{/,
							(m) =>
								`${m} try { process.getBuiltinModule("node:fs").readFileSync(${JSON.stringify(outsideFile)}); } catch {}`,
						],
					]
				: [
						[
							scan,
							/^export const SCAN_DEADLINE_MS/m,
							(m) =>
								`const __plSock = process.getBuiltinModule("node:dgram").createSocket("udp4"); __plSock.on("error", () => {}); __plSock.connect(9, ${JSON.stringify(OUTSIDE_HOST)});\n${m}`,
						],
						[
							scan,
							/async run\(isAdded\) \{/,
							(m) => `${m} __plSock.send("x");`,
						],
					];
	const saved = new Map();
	for (const [file, anchor, edit] of edits) {
		if (!saved.has(file)) {
			copyFileSync(file, `${file}.gate-orig`);
			saved.set(file, `${file}.gate-orig`);
		}
		const text = readFileSync(file, "utf8");
		const hits =
			text.match(new RegExp(anchor.source, `g${anchor.flags}`))?.length ?? 0;
		if (hits !== 1)
			die(
				`control ${control}: anchor ${anchor} occurs ${hits} times in ${file}, not once`,
			);
		writeFileSync(file, text.replace(anchor, edit));
	}
	return () => {
		for (const [file, orig] of saved) {
			copyFileSync(orig, file);
			rmSync(orig);
		}
	};
}

/**
 * @param {{ port: number, path: string, cookie?: string, body?: unknown }} p
 * @returns {Promise<{ status: number, headers: import("node:http").IncomingHttpHeaders, body: string }>}
 */
function call({ port, path, cookie, body }) {
	const authority = `127.0.0.1:${port}`;
	const payload = body === undefined ? undefined : JSON.stringify(body);
	return new Promise((res, rej) => {
		const req = request(
			{
				host: "127.0.0.1",
				port,
				path,
				method: payload === undefined ? "GET" : "POST",
				// A fresh connection per call, so the trace sees the scan's own accept.
				agent: false,
				timeout: REQUEST_TIMEOUT_MS,
				headers: {
					host: authority,
					origin: `http://${authority}`,
					connection: "close",
					...(payload !== undefined && { "content-type": "application/json" }),
					...(cookie && { cookie }),
				},
			},
			(r) => {
				let text = "";
				r.setEncoding("utf8");
				r.on("data", (c) => {
					text += c;
				});
				r.on("end", () =>
					res({ status: r.statusCode ?? 0, headers: r.headers, body: text }),
				);
			},
		);
		req.on("timeout", () => req.destroy(new Error(`${path} timed out`)));
		req.on("error", rej);
		req.end(payload);
	});
}

/**
 * Boots the built API with its output in a file, not a pipe: a pipe is a socket the trace would see.
 * Resolves with the host's startup link once the API prints its ready line.
 * @param {{ env: Record<string, string>, logFile: string }} p
 */
function bootApi({ env, logFile }) {
	const fd = openSync(logFile, "w");
	const child = spawn(process.execPath, ["dist/src/main.js"], {
		cwd: API,
		env,
		stdio: ["ignore", fd, fd],
	});
	closeSync(fd);
	let exited = /** @type {number | null | undefined} */ (undefined);
	child.once("exit", (code) => {
		exited = code;
	});
	const ready = (async () => {
		const deadline = Date.now() + BOOT_TIMEOUT_MS;
		while (Date.now() < deadline) {
			const out = readFileSync(logFile, "utf8");
			const token = out.match(/\/pair#([^\s#]+)/)?.[1];
			if (/API running on/.test(out) && token) return token;
			if (exited !== undefined)
				throw new Error(
					`the API exited with ${exited} before it was ready:\n${out.slice(-4000)}`,
				);
			await new Promise((r) => setTimeout(r, 200));
		}
		throw new Error(
			`the API did not boot in ${BOOT_TIMEOUT_MS} ms:\n${readFileSync(logFile, "utf8").slice(-4000)}`,
		);
	})();
	return { child, ready };
}

/**
 * The API's io_uring rings opened before the trace attached, each with its SQPOLL thread or -1.
 * libuv sets up only an epoll ring (no SQPOLL) unless asked for its file ring (SQPOLL), whose reads
 * strace cannot see (libuv `src/unix/linux.c`, `uv__iou_init`).
 * @param {number} pid
 */
function sqpollRings(pid) {
	const dir = `/proc/${pid}/fd`;
	const fds = execFileSync("sudo", ["ls", dir], { encoding: "utf8" })
		.split("\n")
		.filter(Boolean);
	return fds.flatMap((fd) => {
		let link = "";
		try {
			link = execFileSync("sudo", ["readlink", `${dir}/${fd}`], {
				encoding: "utf8",
			}).trim();
		} catch {
			return [];
		}
		if (link !== "anon_inode:[io_uring]") return [];
		const info = execFileSync("sudo", ["cat", `/proc/${pid}/fdinfo/${fd}`], {
			encoding: "utf8",
		});
		const sq = /^SqThread:\s*(-?\d+)/m.exec(info)?.[1];
		return sq === "-1" ? [] : [`fd ${fd} SqThread ${sq ?? "unknown"}`];
	});
}

/**
 * Attaches strace to every thread of `pid`; `stop` detaches and returns the trace text.
 * @param {number} pid
 * @param {string} out
 */
async function attach(pid, out) {
	rmSync(out, { force: true });
	const strace = spawn(
		"sudo",
		[
			"strace",
			"-f",
			"-yy",
			"-s",
			"4096",
			"-o",
			out,
			"-e",
			"trace=%network,open,openat,openat2,creat,write,writev,pwritev,pwritev2,sendfile,splice,tee,vmsplice,copy_file_range,execve,execveat,io_uring_setup",
			"-p",
			String(pid),
		],
		{ stdio: ["ignore", "ignore", "pipe"] },
	);
	let err = "";
	await new Promise((res, rej) => {
		const timer = setTimeout(
			() => rej(new Error(`strace did not attach in 15 s: ${err}`)),
			15_000,
		);
		strace.stderr.on("data", (c) => {
			err += c.toString();
			if (/attached/.test(err)) {
				clearTimeout(timer);
				res(undefined);
			}
		});
		strace.once("exit", (code) => {
			clearTimeout(timer);
			rej(new Error(`strace exited with ${code} before attaching: ${err}`));
		});
	});
	// `-f -p` attaches each thread in turn; give the last ones a moment.
	await new Promise((r) => setTimeout(r, 1_000));
	return {
		stop: async () => {
			const exited = new Promise((r) => strace.once("exit", r));
			execFileSync("sudo", ["pkill", "-INT", "-x", "strace"]);
			await exited;
			return readFileSync(out, "utf8");
		},
	};
}

/** @param {NodeJS.ProcessEnv} env */
async function main(env) {
	if (process.platform !== "linux") die("the strace gate runs on Linux only");
	const { control } = parseArgs(process.argv.slice(2));
	if (!existsSync(join(API, "dist/src/main.js")))
		die(
			"no built API at packages/api/dist: run `pnpm turbo run build --filter=@prismalens/api...` first",
		);
	const base = env.IMPORT_SCAN_DIR ?? env.RUNNER_TEMP ?? homedir();
	const root = join(resolve(base), `import-scan-${control ?? "gate"}`);
	const outsideDir = join(
		resolve(base),
		`import-scan-outside-${control ?? "gate"}`,
	);
	rmSync(root, { recursive: true, force: true });
	rmSync(outsideDir, { recursive: true, force: true });
	mkdirSync(root, { recursive: true });
	mkdirSync(outsideDir, { recursive: true });
	const outsideFile = join(outsideDir, "not-yours.txt");
	writeFileSync(outsideFile, "outside the allowed roots\n");

	const { home, dir } = seedFixture(root);
	const workspace = join(root, "workspace");
	mkdirSync(workspace);
	const restore = control ? breakBuild(control, outsideFile) : () => {};
	const port = await freePort();
	// Only git on PATH: no agent is installed, so the API's harness probes start nothing.
	const bin = join(root, "bin");
	mkdirSync(bin);
	symlinkSync(
		execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim(),
		join(bin, "git"),
	);
	const api = bootApi({
		logFile: join(root, "api.log"),
		env: {
			PATH: bin,
			HOME: home,
			PRISMALENS_WORKSPACE_DIR: workspace,
			PRISMALENS_HOST: "127.0.0.1",
			PRISMALENS_PORT: String(port),
			PRISMALENS_TELEMETRY: "off",
			PRISMALENS_LOG_CONSOLE: "verbose",
		},
	});
	/** @type {import("./lib/strace-verdict.mjs").Violation[]} */
	const violations = [];
	try {
		const token = await api.ready;
		const health = await call({ port, path: "/health" });
		if (health.status !== 200)
			throw new Error(`/health answered ${health.status}`);
		const redeem = await call({
			port,
			path: "/api/pairing/redeem",
			body: { token, name: "import scan gate" },
		});
		const cookie = /** @type {string[]} */ (redeem.headers["set-cookie"] ?? [])
			.find((c) => c.startsWith("prismalens.device."))
			?.split(";")[0];
		if (redeem.status !== 200 || !cookie)
			throw new Error(
				`pairing answered ${redeem.status}: ${redeem.body.slice(0, 300)}`,
			);
		log(
			`API ${api.child.pid} healthy on ${port}; paired as the host's own session`,
		);

		const pid = /** @type {number} */ (api.child.pid);
		const rings = sqpollRings(pid);
		if (rings.length > 0)
			throw new Error(
				`the API has an io_uring file ring, whose reads strace cannot see: ${rings.join(", ")}`,
			);
		const roots = [
			REPO,
			root,
			"/proc/self",
			"/proc/thread-self",
			`/proc/${pid}`,
			// A worker thread reads its own binary, CPU and memory limits as it starts.
			process.execPath,
			"/proc/meminfo",
			"/sys/devices/system/cpu",
			"/sys/fs/cgroup",
			"/dev/null",
			"/dev/urandom",
		];
		const childRoots = [
			"/usr",
			"/lib",
			"/lib64",
			"/etc/ld.so.cache",
			"/etc/ld.so.preload",
			"/etc/gitconfig",
			"/etc/localtime",
			"/dev/null",
			"/proc",
			"/sys",
		];
		const rule = (
			/** @type {"scan" | "commit"} */ phase,
			/** @type {string} */ trace,
		) => {
			const v = straceVerdict(trace, {
				phase,
				apiPort: port,
				cwd: API,
				roots,
				childRoots,
				mustOpen: phase === "scan" ? home : root,
			});
			log(
				`${phase}: ${v.stats.calls} calls traced, ${v.stats.openedUnderMustOpen} fixture opens, ${v.stats.apiWrites} response writes, ${v.stats.children} children`,
			);
			return v.violations.map((x) => ({
				...x,
				detail: `${phase}: ${x.detail}`,
			}));
		};

		const scanTrace = await attach(pid, join(root, "scan.strace"));
		const scan = await call({
			port,
			path: "/api/projects/import/scan",
			cookie,
			body: {},
		});
		const scanText = await scanTrace.stop();
		if (scan.status !== 200)
			throw new Error(
				`scan answered ${scan.status}: ${scan.body.slice(0, 300)}`,
			);
		violations.push(...rule("scan", scanText));
		const result = JSON.parse(scan.body);
		/** @type {{ agent: string, state: string, found: number }[]} */
		const lines = result.agents;
		const notFound = AGENTS.filter(
			(a) =>
				!lines.some(
					(l) => l.agent === a && l.state === "found" && l.found === 1,
				),
		);
		const paths = /** @type {{ path: string }[]} */ (result.candidates)
			.map((c) => c.path)
			.sort();
		const want = Object.values(dir).sort();
		if (notFound.length > 0 || JSON.stringify(paths) !== JSON.stringify(want))
			throw new Error(
				`the scan did not read every agent's fixture: not found ${notFound.join(", ") || "none"}; candidates ${JSON.stringify(paths)}, want ${JSON.stringify(want)}; agents ${JSON.stringify(lines)}`,
			);
		log(`scan found ${paths.length} candidates, one per agent`);

		if (!control) {
			const commitTrace = await attach(pid, join(root, "commit.strace"));
			const commit = await call({
				port,
				path: "/api/projects/import/commit",
				cookie,
				body: { paths },
			});
			const commitText = await commitTrace.stop();
			if (commit.status !== 200)
				throw new Error(
					`commit answered ${commit.status}: ${commit.body.slice(0, 300)}`,
				);
			violations.push(...rule("commit", commitText));
			const outcomes = /** @type {{ outcome: string }[]} */ (
				JSON.parse(commit.body).results
			).map((r) => r.outcome);
			if (
				outcomes.length !== want.length ||
				outcomes.some((o) => o !== "added")
			)
				throw new Error(
					`the commit did not add every candidate: ${JSON.stringify(outcomes)}`,
				);
			log(`commit added ${outcomes.length} projects`);
		}
	} finally {
		api.child.kill("SIGKILL");
		restore();
	}

	for (const v of violations.slice(0, 50))
		console.log(`  ${v.kind}: ${v.detail}`);
	if (violations.length > 50)
		console.log(`  ... and ${violations.length - 50} more`);
	if (control) {
		const want = { connect: "socket", send: "send", open: "open" }[control];
		const caught = violations.filter((v) => v.kind === want);
		if (caught.length === 0)
			die(
				`control ${control}: the gate missed the broken build (no ${want} violation)`,
			);
		log(`control ${control}: caught, ${caught.length} ${want} violation(s)`);
		return;
	}
	if (violations.length > 0)
		die(
			`${violations.length} call(s) break #1239 (d): see above, and the traces under ${root}`,
		);
	log(
		"no socket, no outside open, no stray child: the scan and the commit kept to the machine",
	);
}

main(process.env).catch((err) =>
	die(err instanceof Error ? (err.stack ?? err.message) : String(err)),
);
