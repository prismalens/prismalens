// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { setTimeout as sleep } from "node:timers/promises";
import type { CanonicalEvent } from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 60_000 }); // a turn to its held step, then git held 2 s past the stop (#1154)

const git = vi.hoisted(() => ({ during: null as null | (() => Promise<void>) }));

// Runs `git.during` while the turn's changes are measured, which git does in the worktree.
vi.mock("../../src/threads/runs/changes-base.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../src/threads/runs/changes-base.js")>();
	return {
		...actual,
		changesBase: async (...args: Parameters<typeof actual.changesBase>) => {
			await git.during?.();
			return actual.changesBase(...args);
		},
	};
});

const pl = new ScenarioApp();

beforeAll(() => pl.boot(), 60_000);

afterAll(() => pl.dispose());

describe("Stopping PrismaLens leaves no git in a thread's worktree", () => {
	it("Given a turn whose changes git still measures, When PrismaLens stops, Then git ends before the stop does", async () => {
		const project = await pl.projectWithRepo("measured");
		const { threadId } = await pl.api<{ threadId: string }>("/threads", {
			method: "POST",
			body: {
				subject: { kind: "project", repositoryId: project.id },
				text: "measured fake-session:live-resume",
				accessLevel: "auto",
			},
		});
		await eventually(
			() => pl.api<{ events: CanonicalEvent[] }>(`${threadPath(threadId)}/events?limit=200`),
			(page) => page.events.some((e) => e.kind === "tool_result" && e.result.toolCallId === "toolu_live"),
			"the run to reach its held step",
			30_000,
		);
		const { observeSqliteCalls } = await import("../../src/store/index.js");
		const order: string[] = [];
		let unobserve = () => {};
		const closed = new Promise<void>((r) => {
			unobserve = observeSqliteCalls((kind) => {
				if (kind !== "dispose") return;
				order.push("database closed");
				r();
			});
		});
		// Held past the stop: it ends early only if the stop did not wait for it.
		const measured = new Promise<void>((r) => {
			git.during = async () => {
				git.during = null;
				await Promise.race([closed, sleep(2_000)]);
				order.push("git ends");
				r();
			};
		});

		await pl.stop();
		await measured;
		unobserve();

		expect(order).toEqual(["git ends", "database closed"]);
	});
});
