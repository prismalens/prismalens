// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Retrying a chat's undelivered first message: a second send of it starts nothing new. */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { installFakeAgent } from "../../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, ScenarioApp } from "../../../test/scenarios/support/scenario-app.js";
import { AttachmentsService, attachmentsDir } from "../investigations/attachments.service.js";
import { InvestigationsService } from "../investigations/investigations.service.js";
import { ThreadMenuService } from "./thread-menu.service.js";

vi.setConfig({ testTimeout: 25_000 }); // slowest test 8167 ms on CI; 3x, rounded up to the second

const pl = new ScenarioApp();
const TEXT = "look at this file please";
const SESSION = join(mkdtempSync(join(tmpdir(), "pl-retry-")), "session.json");
writeFileSync(
	SESSION,
	JSON.stringify({
		configOptions: [{ id: "model", name: "Model", category: "model", type: "select", currentValue: "old", options: [{ value: "old", name: "old" }, { value: "new", name: "new" }] }],
		turns: [[{ say: "Read both." }]],
	}),
);

beforeAll(async () => {
	installFakeAgent(join(pl.workspace, "harness-bin"), { binaries: ["opencode"], session: SESSION, stateDir: pl.fakeState });
	await pl.boot();
	// Nothing claims a job here: the tests read the jobs table as the start left it.
	const { DispatchService } = await import("../../infrastructure/dispatch/dispatch.service.js");
	await pl.resolve<InstanceType<typeof DispatchService>>(DispatchService)!["dispatcher"].stop();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
}, 60_000);

const FILES = [
	{ name: "first.txt", bytes: "abc\nline two \u00e9\n", at: 8 },
	{ name: "second.txt", bytes: "second file\n" },
];

async function failedChat(): Promise<{ parentId: string; uploaded: string[] }> {
	const prisma = await pl.prisma();
	const attachments = pl.resolve<AttachmentsService>(AttachmentsService)!;
	const { id } = await prisma.investigation.create({
		data: { kind: "chat", status: "failed", title: "refused first", model: "old" },
	});
	const refs: { id: string }[] = [];
	for (const { name, bytes, at } of FILES) {
		const stored = await attachments.uploadForRun(id, new File([bytes], name, { type: "text/plain" }));
		refs.push({ ...stored, ...(at === undefined ? {} : { at }) });
	}
	await prisma.investigationEvent.create({
		data: {
			investigationId: id,
			seq: 1,
			branchId: "run",
			event: JSON.stringify({
				kind: "operator_message",
				runId: id,
				branchId: "run",
				path: [],
				ts: "2026-10-11T00:00:00.000Z",
				seq: 1,
				text: TEXT,
				mode: "queue",
				delivered: false,
				attachments: refs,
			}),
		},
	});
	return { parentId: id, uploaded: refs.map((r) => r.id) };
}

const retry = (parentId: string) =>
	pl.resolve<ThreadMenuService>(ThreadMenuService)!.fork(parentId, "fork", TEXT, undefined, { model: "new" }, true);

describe("retrying a failed chat's first message", () => {
	it("sent twice admits one job with the new model, the original text and its own copies of the files, and no summary", async () => {
		const prisma = await pl.prisma();
		const { parentId, uploaded } = await failedChat();

		const jobMessageId = async () =>
			(JSON.parse((await prisma.job.findFirstOrThrow()).payload) as { chat: { messageId: string } }).chat.messageId;

		const first = await retry(parentId);
		const pressedOnce = await jobMessageId();
		const second = await retry(parentId);
		expect(await jobMessageId()).toBe(pressedOnce);

		const childId = first.investigationId;
		expect(second.investigationId).toBe(childId);
		expect(second.jobId).toBe(first.jobId);
		expect(await prisma.investigation.findMany({ where: { parentId }, select: { id: true } })).toEqual([
			{ id: childId },
		]);
		expect(await prisma.job.findMany({ select: { id: true, investigationId: true } })).toEqual([
			{ id: first.jobId, investigationId: childId },
		]);

		expect(await pl.resolve<InvestigationsService>(InvestigationsService)!.delete(parentId)).toBe(true);
		expect(await prisma.investigation.findUnique({ where: { id: parentId } })).toBeNull();

		const claimed = await prisma.attachment.findMany({ where: { investigationId: childId } });
		expect(claimed.map((a) => a.name).sort()).toEqual(["first.txt", "second.txt"]);
		const copies = FILES.map(({ name, bytes, at }) => {
			const { id } = claimed.find((a) => a.name === name)!;
			const path = join(attachmentsDir(), id);
			const size = Buffer.byteLength(bytes);
			return { id, name, mimeType: "text/plain", size, path, ...(at === undefined ? {} : { at }) };
		});
		expect(copies.filter((c) => uploaded.includes(c.id))).toEqual([]);
		const job = await prisma.job.findUniqueOrThrow({ where: { investigationId: childId } });
		const payload = JSON.parse(job.payload) as { model: string; chat: unknown };
		expect(payload.model).toBe("new");
		expect(payload.chat).toStrictEqual({ text: TEXT, attachments: copies, messageId: pressedOnce });
		expect(copies.map((c) => readFileSync(c.path, "utf8"))).toEqual(FILES.map((f) => f.bytes));

		// The job runs: the new thread's receipt for its first message names that id.
		const { DispatchService } = await import("../../infrastructure/dispatch/dispatch.service.js");
		await pl.resolve<InstanceType<typeof DispatchService>>(DispatchService)!["dispatcher"].start();
		type Shown = { kind: string; text?: string; delivered?: boolean; messageIds?: string[] };
		const events = await eventually(
			async () => (await pl.api<{ events: Shown[] }>(`/threads/${childId}/events?limit=200`)).events,
			(all) => all.some((e) => e.kind === "branch_done"),
			"the new thread's first turn to end",
			15_000,
		);
		expect(events.flatMap((e) => (e.kind === "operator_message" ? [[e.text, e.delivered]] : []))).toEqual([[TEXT, true]]);
		expect(events.flatMap((e) => (e.kind === "message_received" ? [e.messageIds] : []))).toEqual([[pressedOnce]]);
	});
});
