// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

export function requireDisposableWindowsRunner() {
	if (
		process.platform === "win32" &&
		(process.env.GITHUB_ACTIONS !== "true" ||
			process.env.RUNNER_ENVIRONMENT !== "github-hosted")
	)
		throw new Error(
			"Windows desktop proofs require a GitHub-hosted runner; scratch APPDATA does not isolate Start menu shortcuts",
		);
}

export const alive = (pid) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

export async function until(read, what, ms) {
	const deadline = Date.now() + ms;
	for (;;) {
		const value = await read();
		if (value) return value;
		if (Date.now() > deadline)
			throw new Error(`timed out after ${ms} ms waiting for ${what}`);
		await wait(250);
	}
}

export function controller(dir) {
	mkdirSync(dir, { recursive: true });
	const commands = join(dir, "commands.jsonl");
	const eventsFile = join(dir, "events.jsonl");
	writeFileSync(commands, "");
	let id = 0;
	const events = () =>
		existsSync(eventsFile)
			? readFileSync(eventsFile, "utf8")
					.split("\n")
					.filter(Boolean)
					.map((l) => JSON.parse(l))
			: [];
	const send = (command) => {
		id += 1;
		appendFileSync(commands, `${JSON.stringify({ id, ...command })}\n`);
		return id;
	};
	const event = (test, what, ms = 60_000, from = 0) =>
		until(() => events().slice(from).find(test), what, ms);
	const call = async (command, ms = 30_000) => {
		const at = send(command);
		const result = await event(
			(e) => e.kind === "result" && e.id === at,
			`the result of ${command.op}`,
			ms,
		);
		if (!result.ok) throw new Error(`${command.op} failed: ${result.error}`);
		return result.value;
	};
	return { send, call, event, events };
}
