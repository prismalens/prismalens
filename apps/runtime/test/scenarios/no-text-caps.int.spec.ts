// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Words and files a person or an agent sends are taken whole, whatever their length or number. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { RenameThreadSchema, SendThreadMessageSchema } from "@prismalens/wire/schemas";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ThreadSendInput, ThreadStartInput } from "../../src/transport/gateway/tools/thread-tree.js";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 60_000 });

const pl = new ScenarioApp();
beforeAll(async () => {
	await pl.boot();
}, 120_000);
afterAll(async () => {
	await pl.dispose();
}, 120_000);

const prompts = () => {
	try {
		return readFileSync(join(pl.fakeState, "prompts.jsonl"), "utf8");
	} catch {
		return "";
	}
};

describe("a long message", () => {
	it("of 100,000 characters reaches the agent whole", async () => {
		const text = `${"lengthy ".repeat(12_500)}end-of-the-long-message`;

		const { threadId } = await pl.api<{ threadId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text, harness: "opencode" },
		});

		await eventually(
			async () => prompts(),
			(p) => p.includes("end-of-the-long-message"),
			"the agent to be prompted",
			20_000,
		);
		expect(prompts()).toContain(text);
		const row = await (await pl.prisma()).thread.findUniqueOrThrow({ where: { id: threadId } });
		expect(row.title?.length).toBeLessThanOrEqual(80);
	});

	it("keeps every character of a follow-up", () => {
		const text = "a".repeat(100_000);

		expect(SendThreadMessageSchema.parse({ text }).text).toBe(text);
	});
});

describe("files on one message", () => {
	it("takes an eleventh", () => {
		const attachments = Array.from({ length: 11 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);

		expect(SendThreadMessageSchema.parse({ text: "", attachments }).attachments).toEqual(attachments);
	});
});

describe("a thread title", () => {
	it("of 200 characters is renamed to and stored whole", async () => {
		const title = "t".repeat(200);
		const { threadId: id } = await pl.api<{ threadId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text: "Name me", harness: "opencode" },
		});
		expect(RenameThreadSchema.parse({ id, title }).title).toBe(title);

		await pl.api(`${threadPath(id)}/title`, { method: "POST", body: { title } });

		const row = await (await pl.prisma()).thread.findUniqueOrThrow({ where: { id } });
		expect(row.title).toBe(title);
	});
});

describe("an agent's words to a thread", () => {
	it("takes a 100,000 character message", () => {
		const text = "m".repeat(100_000);

		expect(ThreadSendInput.parse({ to: "starter", text, requestId: "r-1" }).text).toBe(text);
	});

	it("takes a one-letter title and brief, and a long pair", () => {
		const long = { title: "T".repeat(300), brief: "b".repeat(100_000), requestId: "r-1" };

		expect(ThreadStartInput.parse(long)).toMatchObject({ title: long.title, brief: long.brief });
		expect(ThreadStartInput.parse({ title: "T", brief: "b", requestId: "r-2" })).toMatchObject({ title: "T", brief: "b" });
	});
});
