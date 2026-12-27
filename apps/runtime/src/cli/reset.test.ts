// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type ChildProcess, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, parse } from "node:path";
import { fileURLToPath } from "node:url";
import { openHome } from "../host/config/index.js";
import consola from "consola";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import resetCommand, { refuseReason } from "./reset.js";

// reset imports the config package on first run; loading it with the file keeps that
// cold load (1.3 s on Windows, more under load) out of the first case's time (#1154).
await import("../host/config/index.js");

describe("refuseReason", () => {
	const base = mkdtempSync(join(tmpdir(), "pl-reset-"));

	it("allows a directory holding home.json", () => {
		const ws = join(base, "ws");
		mkdirSync(ws);
		openHome(ws);
		mkdirSync(join(ws, "run"));
		expect(refuseReason(ws)).toBe(null);
	});

	it("refuses a directory without home.json", () => {
		const other = join(base, "other");
		mkdirSync(other);
		expect(refuseReason(other)).toBe(`${other} has no home.json, so it is not a PrismaLens home`);
	});

	it("refuses a missing directory", () => {
		expect(refuseReason(join(base, "gone"))).toMatch(/does not exist/);
	});

	it("refuses the home directory and the filesystem root, even with a marker", () => {
		const home = join(base, "home");
		mkdirSync(home);
		writeFileSync(join(home, "home.json"), "{}");
		expect(refuseReason(home, home)).toBe(`${home} is not a PrismaLens home`);
		expect(refuseReason(parse(base).root, home)).toBe(`${parse(base).root} is not a PrismaLens home`);
	});

	it("refuses when lock is held by a live pid, keeping directory intact", async () => {
		const ws = join(base, "ws-live");
		mkdirSync(ws);
		openHome(ws);
		mkdirSync(join(ws, "run"));
		writeFileSync(
			join(ws, "run", "prismalens.lock"),
			JSON.stringify({
				pid: process.ppid,
				port: 6473,
				startedAt: new Date().toISOString(),
			}),
		);
		const exitSpy = vi
			.spyOn(process, "exit")
			.mockImplementation((() => undefined as never));
		const errorSpy = vi.spyOn(consola, "error").mockImplementation(() => {});
		try {
			process.env.PRISMALENS_HOME = ws;
			await resetCommand.run!({
				args: { yes: true },
				rawArgs: [],
				cmd: resetCommand,
			});
			expect(exitSpy).toHaveBeenCalledWith(1);
			expect(errorSpy).toHaveBeenCalledWith(
				expect.stringMatching(
					/PrismaLens is running on this home \(pid \d+, port 6473\)\. Stop it first\./,
				),
			);
			expect(existsSync(ws)).toBe(true);
		} finally {
			exitSpy.mockRestore();
			errorSpy.mockRestore();
		}
	});

	it("proceeds when lock is stale", async () => {
		const ws = join(base, "ws-stale");
		mkdirSync(ws);
		openHome(ws);
		mkdirSync(join(ws, "run"));
		writeFileSync(
			join(ws, "run", "prismalens.lock"),
			JSON.stringify({
				pid: 999999999,
				port: 6473,
				startedAt: new Date().toISOString(),
			}),
		);
		const exitSpy = vi
			.spyOn(process, "exit")
			.mockImplementation((() => undefined as never));
		try {
			process.env.PRISMALENS_HOME = ws;
			await resetCommand.run!({
				args: { yes: true },
				rawArgs: [],
				cmd: resetCommand,
			});
			expect(exitSpy).not.toHaveBeenCalled();
			expect(existsSync(ws)).toBe(false);
		} finally {
			exitSpy.mockRestore();
		}
	});

	it("refuses a lock it cannot read rather than deleting under it (#776 review)", async () => {
		const ws = join(base, "ws-unreadable");
		mkdirSync(ws);
		openHome(ws);
		mkdirSync(join(ws, "run"));
		writeFileSync(join(ws, "run", "prismalens.lock"), "{not json");
		const exitSpy = vi
			.spyOn(process, "exit")
			.mockImplementation((() => undefined as never));
		const errorSpy = vi.spyOn(consola, "error").mockImplementation(() => {});
		try {
			process.env.PRISMALENS_HOME = ws;
			await resetCommand.run!({
				args: { yes: true },
				rawArgs: [],
				cmd: resetCommand,
			});
			expect(exitSpy).toHaveBeenCalledWith(1);
			expect(errorSpy).toHaveBeenCalledWith(
				expect.stringMatching(/cannot be read yet/),
			);
			expect(existsSync(join(ws, "home.json"))).toBe(true);
		} finally {
			exitSpy.mockRestore();
			errorSpy.mockRestore();
		}
	});

	it("holds the lock while it asks, so a pl up started meanwhile is refused", async () => {
		const ws = join(base, "ws-held-by-reset");
		mkdirSync(ws);
		openHome(ws);
		mkdirSync(join(ws, "run"));
		const { readWorkspaceLockState } = await import("../host/config/index.js");
		let seen: string | undefined;
		const promptSpy = vi.spyOn(consola, "prompt").mockImplementation((async () => {
			const state = readWorkspaceLockState(ws);
			seen = state.kind === "held" ? String(state.owner.pid) : state.kind;
			return false;
		}) as typeof consola.prompt);
		const infoSpy = vi.spyOn(consola, "info").mockImplementation(() => {});
		try {
			process.env.PRISMALENS_HOME = ws;
			await resetCommand.run!({
				args: {},
				rawArgs: [],
				cmd: resetCommand,
			});
			expect(seen).toBe(String(process.pid));
			expect(readWorkspaceLockState(ws).kind).toBe("free");
			expect(existsSync(join(ws, "home.json"))).toBe(true);
		} finally {
			promptSpy.mockRestore();
			infoSpy.mockRestore();
		}
	});
});

// The browser lock is an OS-level SQLite lock. POSIX record locks never conflict inside one
// process, so the holder is always a separate Node process.
const SCRATCH_ENV = [
	"HOME",
	"USERPROFILE",
	"LOCALAPPDATA",
	"APPDATA",
	"TEMP",
	"TMP",
	"TMPDIR",
	"XDG_CONFIG_HOME",
	"XDG_DATA_HOME",
	"XDG_CACHE_HOME",
	"XDG_STATE_HOME",
	"XDG_RUNTIME_DIR",
	"XDG_DATA_DIRS",
	"XDG_CONFIG_DIRS",
	"PRISMALENS_HOME",
	"CODEX_HOME",
	"TURBO_CONFIG_DIR_PATH",
] as const;

const HOLDER = `
import { acquireBrowserLock } from "./src/host/config/index.ts";
function acquireAndDrop() {
	return acquireBrowserLock(process.argv[1]) !== null;
}
const taken = acquireAndDrop();
globalThis.gc();
globalThis.gc();
console.log(taken ? "held" : "busy");
setInterval(() => {}, 1000);
`;

const cliDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

describe("reset and the browser lock", () => {
	const scratch = mkdtempSync(join(tmpdir(), "pl-reset-lock-"));
	const saved = new Map(SCRATCH_ENV.map((k) => [k, process.env[k]]));
	const children: ChildProcess[] = [];
	let n = 0;

	// Fresh scratch paths for every variable; PRISMALENS_HOME is the home itself, a marked directory.
	// `ownParent` nests it in a directory holding nothing else, so a test can read or lock that parent.
	const useScratchEnv = (ownParent = false): { env: Record<string, string>; ws: string } => {
		const dir = join(scratch, `env-${n++}`);
		const env = Object.fromEntries(SCRATCH_ENV.map((k) => [k, join(dir, k)]));
		for (const k of SCRATCH_ENV) {
			mkdirSync(env[k]!, { recursive: true });
			process.env[k] = env[k];
		}
		const ws = ownParent ? join(env.PRISMALENS_HOME!, "parent", "home") : env.PRISMALENS_HOME!;
		mkdirSync(ws, { recursive: true });
		env.PRISMALENS_HOME = ws;
		process.env.PRISMALENS_HOME = ws;
		openHome(ws);
		mkdirSync(join(ws, "run"));
		mkdirSync(join(ws, "data", "nested"), { recursive: true });
		writeFileSync(join(ws, "data", "nested", "app.db"), "db");
		return { env, ws };
	};

	const startHolder = async (home: string, env: Record<string, string>): Promise<ChildProcess> => {
		const child = spawn(process.execPath, ["--import", "tsx", "--expose-gc", "--input-type=module", "-e", HOLDER, home], {
			cwd: cliDir,
			env: { ...process.env, ...env },
			stdio: ["ignore", "pipe", "pipe"],
		});
		children.push(child);
		let out = "";
		let err = "";
		child.stderr!.on("data", (d) => {
			err += String(d);
		});
		const line = await new Promise<string>((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error(`holder silent: ${err}`)), 30_000);
			child.stdout!.on("data", (d) => {
				out += String(d);
				if (out.includes("\n")) {
					clearTimeout(timer);
					resolve(out.trim());
				}
			});
			child.on("exit", (code) => {
				clearTimeout(timer);
				reject(new Error(`holder exited ${code}: ${err}`));
			});
		});
		expect(line).toBe("held");
		return child;
	};

	const runReset = async () => {
		const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => undefined as never));
		const errorSpy = vi.spyOn(consola, "error").mockImplementation(() => {});
		try {
			await resetCommand.run!({ args: { yes: true }, rawArgs: [], cmd: resetCommand });
			// mockRestore clears the call records, so hand back copies.
			return { exitCalls: [...exitSpy.mock.calls], errorCalls: [...errorSpy.mock.calls] };
		} finally {
			exitSpy.mockRestore();
			errorSpy.mockRestore();
		}
	};

	afterAll(() => {
		rmSync(scratch, { recursive: true, force: true });
	});

	afterEach(async () => {
		const running = children.splice(0).filter((c) => c.exitCode === null && c.signalCode === null);
		const gone = running.map((c) => new Promise((resolve) => c.once("exit", resolve)));
		for (const c of running) c.kill("SIGKILL");
		await Promise.all(gone);
		for (const [k, v] of saved) {
			if (v === undefined) delete process.env[k];
			else process.env[k] = v;
		}
	});

	it("refuses a home whose browser lock another process holds, leaving the home intact", async () => {
		const { env, ws } = useScratchEnv();
		const manifest = readFileSync(join(ws, "home.json"));
		await startHolder(ws, env);
		const { exitCalls, errorCalls } = await runReset();
		expect(errorCalls).toEqual([["PrismaLens is open on this home. Quit it first."]]);
		expect(exitCalls).toEqual([[1]]);
		expect(readFileSync(join(ws, "home.json"))).toEqual(manifest);
		expect(readFileSync(join(ws, "data", "nested", "app.db"), "utf8")).toBe("db");
	});

	it("resets a home whose lock holder crashed", async () => {
		const { env, ws } = useScratchEnv(true);
		const holder = await startHolder(ws, env);
		const exited = new Promise((resolve) => holder.once("exit", resolve));
		holder.kill("SIGKILL");
		await exited;
		const { exitCalls, errorCalls } = await runReset();
		expect(errorCalls).toEqual([]);
		expect(exitCalls).toEqual([]);
		expect(existsSync(ws)).toBe(false);
		expect(readdirSync(dirname(ws))).toEqual([]);
	});

	it("deletes the whole home, nested files included, when nothing holds the lock", async () => {
		const { ws } = useScratchEnv(true);
		const { exitCalls, errorCalls } = await runReset();
		expect(errorCalls).toEqual([]);
		expect(exitCalls).toEqual([]);
		expect(existsSync(join(ws, "data", "nested", "app.db"))).toBe(false);
		expect(existsSync(ws)).toBe(false);
		// No sibling lock file or any other leftover beside the deleted home.
		expect(readdirSync(dirname(ws))).toEqual([]);
	});

	it.skipIf(process.platform !== "linux" || process.getuid?.() === 0)(
		"empties a home whose parent is unwritable, lock included, leaving only the empty directory (skipped off Linux and as root)",
		async () => {
			const { ws } = useScratchEnv(true);
			const parent = dirname(ws);
			chmodSync(parent, 0o555);
			try {
				const { exitCalls, errorCalls } = await runReset();
				expect(errorCalls).toEqual([]);
				expect(exitCalls).toEqual([]);
				expect(readdirSync(parent)).toEqual(["home"]);
				expect(readdirSync(ws)).toEqual([]);
			} finally {
				chmodSync(parent, 0o755);
			}
		},
	);
});
