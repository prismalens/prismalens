// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A picture's size on an upload, on the messages that carry it, and on messages stored without one. */
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ThreadLine } from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { png } from "./support/pictures.js";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 60_000 });

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
	await pl.api("/previews/message-queue", { method: "PUT", body: { on: true } });
}, 120_000);

afterAll(async () => {
	await pl.dispose();
}, 120_000);

type Ref = { id: string; width?: number; height?: number };
/** Every file of this id that an answer lists under a message. */
function refs(answer: unknown, id: string): [number | undefined, number | undefined][] {
	const found: [number | undefined, number | undefined][] = [];
	JSON.stringify(answer, (key, value) => {
		if (key === "attachments" && Array.isArray(value))
			for (const a of value as Ref[]) if (a.id === id) found.push([a.width, a.height]);
		return value;
	});
	return found;
}
const picture = (threadId: string, bytes = png(31, 17)) =>
	pl.uploadFile(`/threads/${threadId}/attachments`, new File([bytes], "chart.png", { type: "image/png" }));

describe("a picture sent in a message", () => {
	it("carries its size on the waiting row and then on the message in the conversation", async () => {
		const key = `w-${randomUUID().slice(0, 8)}`;
		const { investigationId: id } = await pl.api<{ investigationId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text: `Look fake-session:queue-held ${key}`, harness: "opencode" },
		});
		const file = await picture(id);
		expect([(file as Ref).width, (file as Ref).height]).toEqual([31, 17]);

		await pl.api(`${threadPath(id)}/messages`, { method: "POST", body: { mode: "queue", text: "with a chart", attachments: [file.id] } });
		const line = await pl.api<ThreadLine>(`${threadPath(id)}/line`);
		expect(refs(line, file.id)).toEqual([[31, 17]]);

		releaseRun(key, pl.fakeState);
		const events = await eventually(
			() => pl.api(`${threadPath(id)}/events?limit=200`),
			(answer) => refs((answer as { events: { kind: string }[] }).events.filter((e) => e.kind === "operator_message"), file.id).length > 0,
			"the message in the conversation",
			20_000,
		);
		expect(refs((events as { events: { kind: string }[] }).events.filter((e) => e.kind === "operator_message"), file.id)).toEqual([[31, 17]]);
	});
});

describe.each(["operator_message", "message_queued"] as const)("a stored %s whose picture has no size", (kind) => {
	/** A thread holding one message and its file as an older build left them. */
	async function stored(keepsFile = true) {
		const prisma = await pl.prisma();
		const { id } = await prisma.investigation.create({ data: { kind: "chat", status: "completed", title: "from before" } });
		const { attachmentsDir } = await import("../../src/modules/investigations/attachments.service.js");
		// Written behind the app's back: nothing of an upload is remembered.
		const file = { id: randomUUID() };
		mkdirSync(attachmentsDir(), { recursive: true });
		if (keepsFile) writeFileSync(join(attachmentsDir(), file.id), png(31, 17));
		await prisma.attachment.create({ data: { id: file.id, investigationId: id, name: "chart.png", mimeType: "image/png", size: png(31, 17).length, sha256: "0".repeat(64) } });
		const ref = { id: file.id, name: "chart.png", mimeType: "image/png", size: png(31, 17).length };
		const base = { runId: id, branchId: "run", path: [], ts: "2026-10-11T00:00:00.000Z", seq: 1, attachments: [ref], text: "an older chart" };
		const event = kind === "operator_message" ? { ...base, kind, mode: "queue", delivered: true } : { ...base, kind, messageId: randomUUID() };
		await prisma.investigationEvent.create({ data: { investigationId: id, seq: 1, branchId: "run", event: JSON.stringify(event) } });
		return { id, file: file.id };
	}
	const reads = [
		["the events list", (id: string) => `${threadPath(id)}/events?limit=200`],
		["a page of the thread's window", (id: string) => `${threadPath(id)}/window/page?gen=0&around=run%3A1`],
		["one single event", (id: string) => `${threadPath(id)}/window/event?gen=0&key=run%3A1`],
	] as const;

	it.each(reads)("gives the size through %s", async (_name, path) => {
		const m = await stored();

		expect(refs(await pl.api(path(m.id)), m.file)).toEqual([[31, 17]]);
	});

	it.each(reads)("reads as before through %s when the file is gone", async (_name, path) => {
		const m = await stored(false);

		expect(refs(await pl.api(path(m.id)), m.file)).toEqual([[undefined, undefined]]);
	});
});
