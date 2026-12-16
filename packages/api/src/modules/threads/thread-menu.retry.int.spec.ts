// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Retrying a chat's undelivered first message: a second send of it starts nothing new. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ScenarioApp } from "../../../test/scenarios/support/scenario-app.js";
import { AttachmentsService } from "../investigations/attachments.service.js";
import { ThreadMenuService } from "./thread-menu.service.js";
import { ThreadsService } from "./threads.service.js";

vi.setConfig({ testTimeout: 15_000 });

const pl = new ScenarioApp();
const TEXT = "look at this file please";

beforeAll(async () => {
	await pl.boot();
	// Nothing claims a job here: the tests read the jobs table as the start left it.
	const { DispatchService } = await import("../../infrastructure/dispatch/dispatch.service.js");
	await pl.resolve<InstanceType<typeof DispatchService>>(DispatchService)!["dispatcher"].stop();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
}, 60_000);

async function failedChat(files: { name: string; at?: number }[]): Promise<string> {
	const prisma = await pl.prisma();
	const attachments = pl.resolve<AttachmentsService>(AttachmentsService)!;
	const { id } = await prisma.investigation.create({
		data: { kind: "chat", status: "failed", title: "refused first", model: "old" },
	});
	const refs: object[] = [];
	for (const { name, at } of files) {
		const stored = await attachments.uploadForRun(id, new File([name], name, { type: "text/plain" }));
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
	return id;
}

const retry = (parentId: string) =>
	pl.resolve<ThreadMenuService>(ThreadMenuService)!.fork(parentId, "fork", TEXT, undefined, { model: "new" }, true);

describe("retrying a failed chat's first message", () => {
	it("sent twice returns the same child and admits one job", async () => {
		const prisma = await pl.prisma();
		const parentId = await failedChat([{ name: "log.txt", at: 8 }]);

		const first = await retry(parentId);
		const second = await retry(parentId);

		expect(second.investigationId).toBe(first.investigationId);
		expect(second.jobId).toBe(first.jobId);
		const children = await prisma.investigation.findMany({ where: { parentId }, select: { id: true } });
		expect(children).toEqual([{ id: first.investigationId }]);
		const jobs = await prisma.job.findMany({
			where: { investigationId: { not: parentId } },
			select: { id: true, investigationId: true },
		});
		expect(jobs).toEqual([{ id: first.jobId, investigationId: first.investigationId }]);
	});

	it("keeps the first file at offset 8 when the second has no offset", async () => {
		const prisma = await pl.prisma();
		const parentId = await failedChat([{ name: "first.txt", at: 8 }, { name: "second.txt" }]);
		const start = vi
			.spyOn(pl.resolve<ThreadsService>(ThreadsService)!, "start")
			.mockResolvedValueOnce({ investigationId: "retry-1", jobId: "job-1", queued: true });
		try {
			await retry(parentId);

			expect(start).toHaveBeenCalledTimes(1);
			const input = start.mock.calls[0]![0];
			const names = await Promise.all(
				input.attachments!.map(
					async (id) => (await prisma.attachment.findUniqueOrThrow({ where: { id } })).name,
				),
			);
			expect(names).toEqual(["first.txt", "second.txt"]);
			expect(input.attachmentsAt).toEqual([8]);
		} finally {
			start.mockRestore();
		}
	});
});
