// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	CanonicalEvent,
	OpenThread,
} from "@prismalens/contracts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ScenarioApp } from "../scenarios/support/scenario-app.js";
import { threadPath } from "@prismalens/contracts/thread-paths";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 81 ms; 3x, rounded up to the second, at least 5 s (#1154)

const pl = new ScenarioApp();
const RUN = "0b3c2f1e-1111-4222-8333-444444444444";

const at = (n: number) => new Date(Date.UTC(2026, 10, 12, 8, 0, n)).toISOString();
const base = (seq: number) => ({
	runId: RUN,
	branchId: "main",
	path: [] as string[],
	seq,
	ts: at(seq),
});

/** A command that runs, fails, or is refused; a refused one may still come back failed. */
type Call = null | "failed" | "denied" | "timed_out" | "denied, answered";

async function insert(id: string, list: CanonicalEvent[]) {
	const prisma = await pl.prisma();
	for (const e of list)
		await prisma.investigationEvent.create({
			data: {
				investigationId: id,
				seq: e.seq,
				branchId: e.branchId,
				event: JSON.stringify(e),
			},
		});
}

beforeAll(async () => {
	await pl.boot();
}, 400_000);
afterAll(async () => {
	await pl.dispose();
});

describe("A refused command in a folded turn of the thread window", () => {
	it("is not counted as run or failed, whether denied or timed out", async () => {
		const prisma = await pl.prisma();
		const id = (
			await prisma.investigation.create({
				data: { kind: "chat", status: "completed", title: "Refused thread" },
			})
		).id;
		const list: CanonicalEvent[] = [];
		let seq = 0;
		/** A turn of commands; each one is refused with an outcome, or runs. */
		const turn = (calls: Call[]) => {
			const start = seq;
			list.push({
				kind: "operator_message",
				...base(seq++),
				text: "Check it",
				mode: "queue",
				delivered: true,
			});
			list.push({
				kind: "agent_step",
				...base(seq++),
				text: "",
				toolCalls: calls.map((_, i) => ({
					toolCallId: `c${start}-${i}`,
					name: "Bash",
					args: { command: `make ${i}` },
				})),
			});
			calls.forEach((outcome, i) => {
				const toolCallId = `c${start}-${i}`;
				if (outcome && outcome !== "failed") {
					const askId = `7a3c2f1e-1111-4222-8333-${String(seq).padStart(12, "0")}`;
					list.push({
						kind: "permission_ask",
						...base(seq++),
						askId,
						title: "Run make",
						detail: "make",
						toolKind: "execute",
						toolCallId,
					});
					list.push({
						kind: "permission_answer",
						...base(seq++),
						askId,
						outcome: outcome === "timed_out" ? outcome : "denied",
					});
				}
				if (outcome !== "denied" && outcome !== "timed_out")
					list.push({
						kind: "tool_result",
						...base(seq++),
						result: {
							name: "Bash",
							toolCallId,
							source: "make",
							ok: outcome === null,
							error: outcome === null ? null : "exit 1",
							preview: "done",
						},
					});
			});
			list.push({
				kind: "agent_step",
				...base(seq++),
				text: "Done",
				toolCalls: [],
			});
			return `main:${start}`;
		};
		const denied = turn(["denied"]);
		const mixed = turn(["denied", null]);
		const lapsed = turn(["timed_out"]);
		const answered = turn(["denied, answered"]);
		const broken = turn(["failed"]);
		turn([null]);
		await insert(id, list);

		const open = await pl.api<OpenThread>(`${threadPath(id)}/window?fold=true`);
		expect(open.page.folded.map((f) => [f.turnKey, f.did])).toEqual([
			[denied, undefined],
			[mixed, expect.objectContaining({ ran: 1, edited: 0, used: 0 })],
			[lapsed, undefined],
			[answered, undefined],
			[broken, expect.objectContaining({ ran: 1 })],
		]);
		expect(
			open.page.folded.map((f) => [f.turnKey, f.failed]),
		).toEqual([
			[denied, 0],
			[mixed, 0],
			[lapsed, 0],
			[answered, 0],
			[broken, 1],
		]);
	});
});
