// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { openTestHome } from "../../../../../vitest.home.fixture.mjs";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpenAPIHandler } from "@orpc/openapi/node";
import { implement } from "@orpc/server";
import {
	ATTACHMENT_TOTAL_MAX_BYTES,
	threadsContract,
} from "@prismalens/contracts";
import { AttachmentsService } from "./attachments.service.js";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 112 ms; 3x, rounded up to the second, at least 5 s (#1154)

const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
	"base64",
);

const DRAFT = "d1111111-1111-4111-8111-111111111111";
const OTHER_DRAFT = "d2222222-2222-4222-8222-222222222222";
const RUN = "c1111111-1111-4111-8111-111111111111";
const OTHER_RUN = "r2222222-2222-4222-8222-222222222222";
const INCIDENT_RUN = "c3333333-3333-4333-8333-333333333333";
const SCHEDULED_RUN = "r4444444-4444-4444-8444-444444444444";

type Row = Record<string, unknown>;

/** A where clause as the service writes it: plain values, null, and `{ in: [...] }`. */
function matches(row: Row, where: Record<string, unknown>): boolean {
	return Object.entries(where).every(([k, v]) => {
		if (v && typeof v === "object" && "in" in v)
			return (v as { in: unknown[] }).in.includes(row[k]);
		return (row[k] ?? null) === v;
	});
}

describe("AttachmentsService: a thread's files are its run's (#1020)", () => {
	let dir: string;
	let rows: Row[];
	const prisma = {
		incident: { findUnique: async () => ({ id: "i1" }) },
		investigation: {
			findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
				where.id === RUN || where.id === OTHER_RUN
					? { incidentId: null }
					: where.id === INCIDENT_RUN
						? { incidentId: "i1" }
						: where.id === SCHEDULED_RUN
							? { incidentId: null, scheduleId: "s1" }
							: null,
			),
		},
		attachment: {
			findFirst: vi.fn(
				async ({ where }: { where: Record<string, unknown> }) =>
					rows.find((r) => matches(r, where)) ?? null,
			),
			findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
				rows.filter((r) => matches(r, where)),
			),
			aggregate: vi.fn(
				async ({
					where,
				}: {
					where: Record<string, unknown>;
					_sum?: { size?: boolean };
				}) => {
					const matching = rows.filter((r) => matches(r, where));
					const total = matching.reduce(
						(acc, r) => acc + (typeof r.size === "number" ? r.size : 0),
						0,
					);
					return { _sum: { size: total } };
				},
			),
			updateMany: vi.fn(
				async ({
					where,
					data,
				}: {
					where: Record<string, unknown>;
					data: Row;
				}) => {
					const hit = rows.filter((r) => matches(r, where));
					for (const r of hit) Object.assign(r, data);
					return { count: hit.length };
				},
			),
			create: vi.fn(async ({ data }: { data: Row }) => {
				const row = {
					id: `a000000${rows.length}-0000-4000-8000-000000000000`,
					createdAt: new Date(),
					incidentId: null,
					investigationId: null,
					draftKey: null,
					...data,
				};
				rows.push(row);
				return row;
			}),
			delete: vi.fn(),
		},
	};
	const service = () =>
		new AttachmentsService(prisma as never, { create: vi.fn() } as never);
	const text = (body: string, name = "notes.txt") =>
		new File([body], name, { type: "text/plain" });

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "pl-attach-thread-"));
		openTestHome(dir);
		rows = [];
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		rmSync(dir, { recursive: true, force: true });
	});

	it("keeps a draft's file under its key with no incident, then hands it to the run that starts with it", async () => {
		const made = await service().uploadDraft(DRAFT, text("todo"));
		expect(made.incidentId).toBeNull();
		expect(rows[0]).toMatchObject({ draftKey: DRAFT, incidentId: null });
		await service().checkDraft(DRAFT, [made.id]);
		const [job] = await service().claimDraft(DRAFT, [made.id], RUN);
		expect(readFileSync(job?.path ?? "", "utf8")).toBe("todo");
		expect(rows[0]).toMatchObject({ investigationId: RUN });
		// Claimed once: the same draft key no longer reaches it, the run does.
		await expect(service().checkDraft(DRAFT, [made.id])).rejects.toThrow(
			/not on this draft/,
		);
		await expect(service().forRun(RUN, [made.id])).resolves.toHaveLength(1);
	});

	it("never lets another draft or another run use a file it does not own", async () => {
		const mine = await service().uploadDraft(DRAFT, text("a"));
		await expect(service().checkDraft(OTHER_DRAFT, [mine.id])).rejects.toThrow(
			/not on this draft/,
		);
		await expect(
			service().claimDraft(OTHER_DRAFT, [mine.id], OTHER_RUN),
		).rejects.toThrow(/not on this thread/);
		const owned = await service().uploadForRun(RUN, text("b", "b.txt"));
		await expect(service().forRun(OTHER_RUN, [owned.id])).rejects.toThrow(
			/not on this thread/,
		);
		await expect(service().readForRun(OTHER_RUN, owned.id)).rejects.toThrow(
			/No such attachment/,
		);
		const file = await service().readForRun(RUN, owned.id);
		expect(await file.body.text()).toBe("b");
	});

	it("serves sandboxed XML, inline images and only the linked incident's files over HTTP", async () => {
		const xml = await service().uploadForRun(
			RUN,
			new File(
				['<?xml version="1.0"?><x:script xmlns:x="http://www.w3.org/1999/xhtml">alert(1)</x:script>'],
				"evil.xml",
				{ type: "application/xml" },
			),
		);
		const png = await service().uploadForRun(
			RUN,
			new File([PNG], "shot.png", { type: "image/png" }),
		);
		const existing = await service().upload("i1", text("before"));
		const handler = new OpenAPIHandler(
			implement(threadsContract).router({
				attachment: implement(threadsContract.attachment).handler(({ input }) =>
					service().readForRun(input.id, input.attachmentId),
				),
			} as never),
		);
		const server = createServer(async (req, res) => {
			const { matched } = await handler.handle(req, res, { prefix: "/api" });
			if (!matched) res.writeHead(404).end();
		});
		await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
		const threads = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/threads`;
		const base = `${threads}/${RUN}/attachments`;
		try {
			const linked = await fetch(
				`${threads}/${INCIDENT_RUN}/attachments/${existing.id}`,
			);
			expect(linked.status).toBe(200);
			expect(await linked.text()).toBe("before");
			const unrelated = await fetch(`${base}/${existing.id}`);
			expect(unrelated.status).toBe(404);
			const doc = await fetch(`${base}/${xml.id}`);
			expect(doc.headers.get("content-disposition")).toMatch(/^attachment;/);
			expect(doc.headers.get("content-security-policy")).toContain("sandbox");
			expect(doc.headers.get("x-content-type-options")).toBe("nosniff");
			const img = await fetch(`${base}/${png.id}`);
			expect(img.headers.get("content-type")).toBe("image/png");
			expect(img.headers.get("content-disposition")).toMatch(/^inline;/);
			expect(img.headers.get("content-security-policy")).toContain("sandbox");
		} finally {
			server.close();
		}
	});

	it("refuses a run that is gone, and uses the linked incident for uploads", async () => {
		await expect(service().uploadForRun("nope", text("x"))).rejects.toThrow(
			/not found/,
		);
		const added = await service().uploadForRun(INCIDENT_RUN, text("after"));
		expect(added.incidentId).toBe("i1");
		const sent = await service().forJob("i1", [added.id]);
		expect(sent.map((item) => item.id)).toEqual([added.id]);
	});

	it("refuses a scheduled check with no incident yet, whose message route takes no files", async () => {
		await expect(
			service().uploadForRun(SCHEDULED_RUN, text("x")),
		).rejects.toThrow(/no incident yet/);
		expect(rows).toHaveLength(0);
	});

	it("hands a draft's file to exactly one of two racing starts", async () => {
		const made = await service().uploadDraft(DRAFT, text("once"));
		const results = await Promise.allSettled([
			service().claimDraft(DRAFT, [made.id], RUN),
			service().claimDraft(DRAFT, [made.id], OTHER_RUN),
		]);
		expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
		expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
		const winner = results[0]?.status === "fulfilled" ? RUN : OTHER_RUN;
		expect(rows[0]).toMatchObject({ investigationId: winner });
	});

	it("claims through the transaction client it is given", async () => {
		const made = await service().uploadDraft(DRAFT, text("tx"));
		const tx = {
			attachment: {
				updateMany: vi.fn(prisma.attachment.updateMany.getMockImplementation()),
				findMany: vi.fn(prisma.attachment.findMany.getMockImplementation()),
			},
		};
		prisma.attachment.updateMany.mockClear();
		prisma.attachment.findMany.mockClear();
		await service().claimDraft(DRAFT, [made.id], RUN, tx as never);
		expect(tx.attachment.updateMany).toHaveBeenCalledTimes(1);
		expect(tx.attachment.findMany).toHaveBeenCalledTimes(1);
		expect(prisma.attachment.updateMany).not.toHaveBeenCalled();
		expect(prisma.attachment.findMany).not.toHaveBeenCalled();
	});

	it("refuses a scheduled check with no incident yet, whose message route takes no files", async () => {
		await expect(
			service().uploadForRun(SCHEDULED_RUN, text("x")),
		).rejects.toThrow(/no incident yet/);
		expect(rows).toHaveLength(0);
	});

	it("keeps one row for the same bytes from one owner, and takes nothing for an empty list", async () => {
		const a = await service().uploadForRun(RUN, text("same"));
		const b = await service().uploadForRun(RUN, text("same", "again.txt"));
		expect(b.id).toBe(a.id);
		expect(rows).toHaveLength(1);
		await expect(service().forRun(RUN, [])).resolves.toEqual([]);
		await expect(service().claimDraft(DRAFT, [], RUN)).resolves.toEqual([]);
		await expect(service().checkDraft(DRAFT, [])).resolves.toBeUndefined();
	});

	it("caps total size across all files on a thread at ATTACHMENT_TOTAL_MAX_BYTES (#1066)", async () => {
		// Another run's rows do not count.
		rows.push({
			id: "a-other",
			investigationId: OTHER_RUN,
			incidentId: null,
			draftKey: null,
			size: ATTACHMENT_TOTAL_MAX_BYTES,
		});

		// Seed this run near the cap without allocating real buffers.
		rows.push({
			id: "a-mine",
			investigationId: RUN,
			incidentId: null,
			draftKey: null,
			size: ATTACHMENT_TOTAL_MAX_BYTES - 10,
		});

		// An upload that would cross ATTACHMENT_TOTAL_MAX_BYTES is refused.
		await expect(
			service().uploadForRun(RUN, text("12345678901", "too-large.txt")),
		).rejects.toThrow("Files up to 200 MB in all");

		// One under it passes.
		const under = await service().uploadForRun(
			RUN,
			text("12345", "fits.txt"),
		);
		expect(under).toMatchObject({ name: "fits.txt" });
	});
});
