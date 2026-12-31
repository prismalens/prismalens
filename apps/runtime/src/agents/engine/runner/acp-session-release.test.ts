// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { PassThrough, Readable, Writable } from "node:stream";
import { expect, it, vi } from "vitest";
import type { HarnessChild } from "../launch/types.js";
import { denyAllPolicy } from "../run/permission.js";
import { AcpSession } from "./acp-client.js";

const released: string[] = [];

// The session makes its own launcher here, so ending the agent and ending the launcher are both its releases.
vi.mock("../launch/process.js", () => ({
	createProcessLauncher: () => ({
		spawn: () => {
			const child = new EventEmitter() as EventEmitter & HarnessChild;
			const stdout = new PassThrough();
			child.stdout = stdout;
			child.stderr = Readable.from([]);
			child.stdin = new Writable({
				write(chunk, _enc, cb) {
					const { id, method } = JSON.parse(String(chunk));
					const result = method === "initialize" ? { protocolVersion: 1 } : { sessionId: "s1" };
					stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
					cb();
				},
			});
			child.killed = false;
			child.kill = (signal) => {
				released.push(`kill ${signal ?? "SIGTERM"}`);
				throw new Error("the agent could not be signalled");
			};
			return child;
		},
		destroy: async () => {
			released.push("destroy");
			throw new Error("the launcher could not be ended");
		},
	}),
}));

it("two releases that fail on one close both run once, and every caller sees both failures", async () => {
	const session = new AcpSession({
		command: "harness",
		args: [],
		cwd: tmpdir(),
		permission: denyAllPolicy,
		initTimeoutMs: 1_000,
	});
	await session.open();
	const seen = await Promise.all(
		[session.close(), session.close()].map((closing) =>
			closing.then(
				() => "closed",
				(error: Partial<AggregateError>) => error.errors?.map((e: Error) => e.message),
			),
		),
	);
	expect(released).toEqual(["kill SIGTERM", "destroy"]);
	const both = ["the agent could not be signalled", "the launcher could not be ended"];
	expect(seen).toEqual([both, both]);
});
