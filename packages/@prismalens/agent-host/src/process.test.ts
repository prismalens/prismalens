// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AGENT_MARK, killProcessTree, spawnAgent } from "./process.js";

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

describe.skipIf(process.platform !== "win32")("killProcessTree on Windows", () => {
	it("returns before taskkill finishes, so the caller's event loop keeps running, then the tree exits", async () => {
		const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
			stdio: "ignore",
			windowsHide: true,
		});
		await once(child, "spawn");
		const pid = child.pid as number;
		const exited = once(child, "exit");

		expect(killProcessTree(child, "SIGKILL")).toBe(true);
		expect(alive(pid)).toBe(true);

		await exited;
		expect(alive(pid)).toBe(false);
	});

	it("with sync, has killed the tree by the time it returns, for an exit listener", async () => {
		const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
			stdio: "ignore",
			windowsHide: true,
		});
		await once(child, "spawn");
		const pid = child.pid as number;

		expect(killProcessTree(child, "SIGKILL", "win32", true)).toBe(true);
		expect(alive(pid)).toBe(false);
	});
});

describe("spawnAgent", () => {
	it("marks the child's environment over the plan's own value, and passes the plan's variables on", async () => {
		const child = spawnAgent({
			command: process.execPath,
			args: ["-e", `process.stdout.write(JSON.stringify([process.env.${AGENT_MARK}, process.env.PL_TEST_PLAN]))`],
			cwd: process.cwd(),
			env: { ...process.env, [AGENT_MARK]: "0", PL_TEST_PLAN: "kept" },
		});
		let out = "";
		child.stdout.on("data", (data) => {
			out += String(data);
		});
		await once(child, "close");
		expect(JSON.parse(out)).toEqual(["1", "kept"]);
	}, 30_000);

	/** Every variable of the child's env whose name is the mark's in any letter case, as [name, value]. */
	async function marks(env: Record<string, string>): Promise<[string, string][]> {
		const child = spawnAgent({
			command: process.execPath,
			args: ["-e", `process.stdout.write(JSON.stringify(Object.entries(process.env).filter(([k]) => k.toUpperCase() === "${AGENT_MARK}")))`],
			cwd: process.cwd(),
			env,
		});
		let out = "";
		child.stdout.on("data", (data) => {
			out += String(data);
		});
		await once(child, "close");
		return JSON.parse(out);
	}
	const unmarked = () =>
		Object.fromEntries(
			Object.entries(process.env).filter(([key]) => key.toUpperCase() !== AGENT_MARK),
		) as Record<string, string>;

	it("puts exactly one PL_AGENT=1 in a child whose plan has none", async () => {
		expect(await marks(unmarked())).toEqual([["PL_AGENT", "1"]]);
	}, 30_000);

	it("puts exactly one PL_AGENT=1 in a child whose plan has another value", async () => {
		expect(await marks({ ...unmarked(), PL_AGENT: "0" })).toEqual([["PL_AGENT", "1"]]);
	}, 30_000);

	it.runIf(process.platform === "win32")("puts exactly one PL_AGENT=1 in a child whose plan spells it pl_agent (Windows)", async () => {
		expect(await marks({ ...unmarked(), pl_agent: "0" })).toEqual([["PL_AGENT", "1"]]);
	}, 30_000);
});

describe.skipIf(process.platform !== "win32")("killProcessTree starts Windows' own taskkill", () => {
	it("runs taskkill from the system folder, not a taskkill.exe in the current folder, and the child exits", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pl-taskkill-"));
		const marker = join(dir, "decoy-ran");
		writeFileSync(join(dir, "mark.cjs"), `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "x"); process.exit(0);`);
		copyFileSync(process.execPath, join(dir, "taskkill.exe"));
		const saved = { cwd: process.cwd(), hiding: process.env.NoDefaultCurrentDirectoryInExePath, opts: process.env.NODE_OPTIONS };
		const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore", windowsHide: true });
		await once(child, "spawn");
		const exited = once(child, "exit");
		// A shell with the first set hides the folder lookup; a person's app runs without it.
		delete process.env.NoDefaultCurrentDirectoryInExePath;
		process.env.NODE_OPTIONS = `--require ${join(dir, "mark.cjs")}`;
		process.chdir(dir);
		try {
			expect(killProcessTree({ pid: child.pid, kill: () => false }, "SIGKILL", "win32", true)).toBe(true);
		} finally {
			process.chdir(saved.cwd);
			if (saved.hiding !== undefined) process.env.NoDefaultCurrentDirectoryInExePath = saved.hiding;
			if (saved.opts === undefined) delete process.env.NODE_OPTIONS;
			else process.env.NODE_OPTIONS = saved.opts;
		}
		await exited;
		expect(existsSync(marker)).toBe(false);
		rmSync(dir, { recursive: true, force: true });
	});
});
