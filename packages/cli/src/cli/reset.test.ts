// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";
import { openHome } from "@prismalens/config";
import consola from "consola";
import { describe, expect, it, vi } from "vitest";
import resetCommand, { refuseReason } from "./reset.js";

// reset imports the config package on first run; loading it with the file keeps that
// cold load (1.3 s on Windows, more under load) out of the first case's time (#1154).
await import("@prismalens/config");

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
		const { readWorkspaceLockState } = await import("@prismalens/config");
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
