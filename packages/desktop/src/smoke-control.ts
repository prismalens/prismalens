// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The packaged app driven by a proof (scripts/proofs/connect.mjs): with
 * PRISMALENS_DESKTOP_SMOKE_CONTROL=<dir> it appends what happens to <dir>/events.jsonl
 * and runs what <dir>/commands.jsonl asks, so a headless run can answer dialogs and
 * click notifications. Parsing is pure; the file loop is `startSmokeControl`.
 */

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type SmokeEvent =
	| { kind: "healthy" }
	| { kind: "login-item"; available: boolean }
	| { kind: "ready" }
	| { kind: "connected"; url: string }
	| { kind: "load"; url: string }
	| { kind: "tick"; status: number | null }
	| { kind: "notification"; index: number; text: string; path: string }
	| {
			kind: "dialog";
			id: number;
			message: string;
			detail: string;
			buttons: string[];
	  }
	| { kind: "result"; id: number; ok: true; value: unknown }
	| { kind: "result"; id: number; ok: false; error: string };

export type SmokeCommand =
	| { id: number; op: "connect"; link: string }
	| { id: number; op: "disconnect" }
	| { id: number; op: "answer"; dialog: number; index: number }
	| { id: number; op: "click-notification"; index: number }
	| { id: number; op: "url" }
	| { id: number; op: "text" }
	| { id: number; op: "stream" }
	| {
			id: number;
			op: "window-state" | "close-window" | "resize-window" | "open-settings";
	  }
	| { id: number; op: "api"; method: string; path: string; body?: unknown }
	| { id: number; op: "browser-read"; script: string }
	| { id: number; op: "browser-type" | "browser-paste"; text: string }
	| { id: number; op: "quit" };

export function eventLine(event: SmokeEvent, at: number, pid: number): string {
	return `${JSON.stringify({ at, pid, ...event })}\n`;
}

const isInt = (v: unknown): v is number => Number.isInteger(v);

function asCommand(v: unknown): SmokeCommand | null {
	if (!v || typeof v !== "object") return null;
	const c = v as Record<string, unknown>;
	if (!isInt(c.id)) return null;
	switch (c.op) {
		case "connect":
			return typeof c.link === "string" ? (c as SmokeCommand) : null;
		case "answer":
			return isInt(c.dialog) && isInt(c.index) ? (c as SmokeCommand) : null;
		case "click-notification":
			return isInt(c.index) ? (c as SmokeCommand) : null;
		case "api":
			return typeof c.method === "string" && typeof c.path === "string"
				? (c as SmokeCommand)
				: null;
		case "browser-read":
			return typeof c.script === "string" ? (c as SmokeCommand) : null;
		case "browser-type":
		case "browser-paste":
			return typeof c.text === "string" ? (c as SmokeCommand) : null;
		case "disconnect":
		case "url":
		case "text":
		case "stream":
		case "window-state":
		case "close-window":
		case "resize-window":
		case "open-settings":
		case "quit":
			return c as SmokeCommand;
		default:
			return null;
	}
}

function parse(text: string): SmokeCommand[] {
	return text.split(/\r?\n/).flatMap((line, i) => {
		if (!line.trim()) return [];
		let value: unknown;
		try {
			value = JSON.parse(line);
		} catch {
			value = null;
		}
		const command = asCommand(value);
		if (!command)
			throw new Error(`smoke control: line ${i + 1} is not a command: ${line}`);
		return [command];
	});
}

/** The commands after id `after`, in file order. */
export function readCommands(text: string, after: number): SmokeCommand[] {
	return parse(text).filter((c) => c.id > after);
}

/** The highest command id in the file, 0 for none. */
export function highestId(text: string): number {
	return parse(text).reduce((max, c) => Math.max(max, c.id), 0);
}

export interface SmokeControl {
	emit(event: SmokeEvent): void;
	/** Shows a dialog to the proof and resolves with the button index it answers. */
	ask(d: {
		message: string;
		detail: string;
		buttons: string[];
	}): Promise<number>;
}

/** Starts the loop: commands already in the file at start are not run again (a relaunch). */
export function startSmokeControl(
	dir: string,
	run: (command: SmokeCommand) => Promise<unknown>,
): SmokeControl {
	const events = join(dir, "events.jsonl");
	const commands = join(dir, "commands.jsonl");
	const read = () =>
		existsSync(commands) ? readFileSync(commands, "utf8") : "";
	let after = highestId(read());
	let dialogs = 0;
	const answers = new Map<number, (index: number) => void>();
	const emit = (event: SmokeEvent) =>
		appendFileSync(events, eventLine(event, Date.now(), process.pid));
	const poll = () => {
		for (const command of readCommands(read(), after)) {
			after = command.id;
			if (command.op === "answer") {
				const answer = answers.get(command.dialog);
				answers.delete(command.dialog);
				answer?.(command.index);
				emit(
					answer
						? { kind: "result", id: command.id, ok: true, value: null }
						: {
								kind: "result",
								id: command.id,
								ok: false,
								error: `no open dialog ${command.dialog}`,
							},
				);
				continue;
			}
			run(command).then(
				(value) => emit({ kind: "result", id: command.id, ok: true, value }),
				(error: unknown) =>
					emit({
						kind: "result",
						id: command.id,
						ok: false,
						error: error instanceof Error ? error.message : String(error),
					}),
			);
		}
	};
	// A timer, not fs.watchFile: its first stat is async, so a command appended before it
	// lands becomes the baseline and never fires (seen on Linux CI, #1479).
	setInterval(poll, 200).unref();
	return {
		emit,
		ask: (d) => {
			const id = ++dialogs;
			emit({ kind: "dialog", id, ...d });
			return new Promise((resolve) => answers.set(id, resolve));
		},
	};
}
