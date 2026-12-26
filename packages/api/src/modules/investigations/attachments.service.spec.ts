// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { openTestHome } from "../../../../../vitest.home.fixture.mjs";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gif, jpeg, png, webp } from "../../../test/scenarios/support/pictures.js";
import { AttachmentsService } from "./attachments.service.js";

const RUN = "11111111-1111-4111-8111-111111111111";

describe("AttachmentsService (R4.3)", () => {
	let dir: string;
	let rows: Record<string, unknown>[];
	const prisma = {
		investigation: { findUnique: vi.fn(async () => ({ scheduleId: null })) },
		attachment: {
			findFirst: vi.fn(async ({ where }: { where: Record<string, string> }) =>
				rows.find((r) => Object.entries(where).every(([k, v]) => r[k] === v)) ?? null,
			),
			findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
				rows.filter((r) => where.id.in.includes(r.id as string)),
			),
			create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
				const row = { id: randomUUID(), createdAt: new Date(), ...data };
				rows.push(row);
				return row;
			}),
			delete: vi.fn(async ({ where }: { where: { id: string } }) => {
				rows = rows.filter((r) => r.id !== where.id);
			}),
			aggregate: vi.fn(async () => ({
				_sum: {
					size: rows.reduce(
						(acc, r) => acc + (typeof r.size === "number" ? r.size : 0),
						0,
					),
				},
			})),
		},
	};
	const service = () => new AttachmentsService(prisma as never);

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "pl-attach-"));
		openTestHome(dir);
		rows = [];
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		rmSync(dir, { recursive: true, force: true });
	});

	const sizeOf = async (name: string, bytes: Buffer | string) => {
		const made = (await service().uploadForRun(RUN, new File([typeof bytes === "string" ? bytes : new Uint8Array(bytes)], name))) as { width?: number; height?: number };
		return { ...("width" in made ? { width: made.width } : {}), ...("height" in made ? { height: made.height } : {}) };
	};

	it.each([
		["a PNG", "a.png", png(31, 17)],
		["a JPEG", "a.jpg", jpeg(31, 17)],
		["a GIF", "a.gif", gif(31, 17)],
		["a WebP", "a.webp", webp(31, 17)],
	])("answers the size of %s", async (_what, name, bytes) => {
		expect(await sizeOf(name, bytes)).toEqual({ width: 31, height: 17 });
	});

	it.each([
		[1, 31, 17],
		[3, 31, 17],
		[4, 31, 17],
		[5, 17, 31],
		[6, 17, 31],
		[7, 17, 31],
		[8, 17, 31],
	])("answers the sides of a JPEG with orientation %i as shown", async (orientation, width, height) => {
		expect(await sizeOf("turned.jpg", jpeg(31, 17, orientation))).toEqual({ width, height });
	});

	it.each([
		["a text file", "a.txt", "31 by 17"],
		["a PDF", "a.pdf", "%PDF-1.4"],
		["picture bytes with no size in them", "a.png", png(31, 17).subarray(0, 8)],
		["a JPEG with no frame", "a.jpg", Buffer.from([0xff, 0xd8, 0xff, 0xd9])],
	])("answers no size for %s", async (_what, name, bytes) => {
		expect(await sizeOf(name, bytes)).toEqual({});
	});

	it("stores a text file on the thread and hands a job its path", async () => {
		const made = await service().uploadForRun(RUN, new File(["14:02 pool exhausted\n"], "app.log", { type: "" }));
		expect(made).toMatchObject({ name: "app.log", mimeType: "text/plain", size: 21 });
		const [job] = await service().forRun(RUN, [made.id]);
		expect(job?.path.startsWith(dir)).toBe(true);
		expect(existsSync(job?.path ?? "")).toBe(true);
		expect(readFileSync(job?.path ?? "", "utf8")).toBe("14:02 pool exhausted\n");
	});

	const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);

	it("takes any file up to 25 MB, a large image and a PDF included, and refuses one over it (#1024)", async () => {
		const big = new File([new Uint8Array(25 * 1024 * 1024 + 1)], "dump.bin", { type: "application/octet-stream" });
		await expect(service().uploadForRun(RUN, big)).rejects.toMatchObject({
			code: "PAYLOAD_TOO_LARGE",
			message: "Files up to 25 MB",
		});
		expect(rows).toHaveLength(0);
		const pdf = await service().uploadForRun(
			RUN,
			new File(["%PDF-1.4\n%\xe2\xe3\xcf\xd3\n"], "report.pdf", { type: "application/pdf" }),
		);
		expect(pdf.mimeType).toBe("application/pdf");
		const large = await service().uploadForRun(
			RUN,
			new File([PNG, new Uint8Array(4 * 1024 * 1024)], "panel.png", { type: "image/png" }),
		);
		expect(large.mimeType).toBe("image/png");
	});

	it("types a file by its bytes, never by what the client claims (R4.3, #1024)", async () => {
		const shot = await service().uploadForRun(RUN, new File([PNG], "panel.jpg", { type: "image/jpeg" }));
		expect(shot.mimeType).toBe("image/png");
		const fake = await service().uploadForRun(RUN, new File(["<script>x</script>"], "panel.png", { type: "image/png" }));
		expect(fake.mimeType).toBe("text/plain");
		const binary = await service().uploadForRun(
			RUN,
			new File([new Uint8Array([0xff, 0xfe, 0x00, 0xc3])], "page.html", { type: "text/html" }),
		);
		expect(binary.mimeType).toBe("application/octet-stream");
	});

	it("keeps no row when the file cannot be written, and the same bytes upload once the disk is back", async () => {
		mkdirSync(join(dir, "data"), { recursive: true });
		writeFileSync(join(dir, "data", "attachments"), "not a directory");
		await expect(service().uploadForRun(RUN, new File(["x"], "a.txt", { type: "text/plain" }))).rejects.toThrow();
		expect(rows).toHaveLength(0);
		rmSync(join(dir, "data", "attachments"));
		const made = await service().uploadForRun(RUN, new File(["x"], "a.txt", { type: "text/plain" }));
		const [job] = await service().forRun(RUN, [made.id]);
		expect(readFileSync(job?.path ?? "", "utf8")).toBe("x");
	});

	it("writes the bytes again when the same upload finds its row without a file", async () => {
		const made = await service().uploadForRun(RUN, new File(["x"], "a.txt", { type: "text/plain" }));
		rmSync(join(dir, "data", "attachments", made.id));
		const again = await service().uploadForRun(RUN, new File(["x"], "a.txt", { type: "text/plain" }));
		expect(again.id).toBe(made.id);
		expect(readFileSync(join(dir, "data", "attachments", made.id), "utf8")).toBe("x");
	});

	it("refuses an id that is not on the thread", async () => {
		await expect(service().forRun(RUN, ["22222222-2222-4222-8222-222222222222"])).rejects.toMatchObject({
			code: "BAD_REQUEST",
		});
	});
});
