// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Runs one command outside every agent's process tree and leaves how it ended in
 * `<dir>/result.json` (#1334 C6). Run by Node as its own process, from
 * source under test, so it imports only packages.
 *
 * `launch <dir>` starts `run <dir>` and exits at once: with its parent gone, a tree kill of
 * PrismaLens on Windows no longer reaches the command.
 */
import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { rename } from "@prismalens/agent-host/held-files";

const TAIL_BYTES = 8 * 1024;
/** How long a child the command left behind may hold its output open after it exits. */
const DRAIN_MS = 2_000;

const [mode, dir] = process.argv.slice(2) as [string, string];

function launch(): void {
	const child = spawn(
		process.execPath,
		[...process.execArgv, fileURLToPath(import.meta.url), "run", dir],
		{ detached: true, stdio: "ignore", windowsHide: true, cwd: dir },
	);
	child.on("spawn", () => {
		process.stdout.write(`${child.pid}\n`);
		child.unref();
	});
}

async function run(): Promise<void> {
	const { command, cwd } = JSON.parse(
		await readFile(join(dir, "command.json"), "utf8"),
	) as { command: string; cwd: string };
	const env = { ...process.env };
	delete env.ELECTRON_RUN_AS_NODE;
	let tail = Buffer.alloc(0);
	let bytes = 0;
	let written = false;
	const finish = async (result: Record<string, unknown>) => {
		if (written) return;
		written = true;
		const file = join(dir, "result.json");
		await writeFile(
			`${file}.tmp`,
			JSON.stringify({
				...result,
				bytes,
				output: tail.toString("utf8"),
				endedAt: new Date().toISOString(),
			}),
		);
		await rename(`${file}.tmp`, file);
		process.exit(0);
	};
	const child = spawn(command, {
		shell: true,
		cwd,
		env,
		windowsHide: true,
		stdio: ["ignore", "pipe", "pipe"],
	});
	const keep = (chunk: Buffer) => {
		bytes += chunk.length;
		tail = Buffer.concat([tail, chunk]).subarray(-TAIL_BYTES);
	};
	child.stdout.on("data", keep);
	child.stderr.on("data", keep);
	child.on("error", (e) => finish({ error: e.message }));
	child.on("exit", (code, signal) =>
		setTimeout(() => finish({ code, signal }), DRAIN_MS),
	);
	child.on("close", (code, signal) => finish({ code, signal }));
}

if (mode === "launch") launch();
else await run();
