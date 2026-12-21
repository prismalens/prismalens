// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REFERENCE_KINDS } from "@prismalens/contracts";
import { insideRoot, lastAnswer, RecordsProvider } from "./records.provider.js";

const RUN = "6a3b1c2d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const INC = "8c8b1c0e-0d55-4f27-9f0a-3e7d1d1b6b11";
const SVC = "1d2e3f40-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
const REPO = "2e3f4051-6b7c-4d8e-9fa0-1b2c3d4e5f60";
const SCH = "3f405162-7c8d-4e9f-a0b1-2c3d4e5f6071";
const ATT = "40516273-8d9e-4fa0-b1c2-3d4e5f607182";
const ALERT = "51627384-9eaf-4ab1-82d3-4e5f60718293";
const BRANCH = "run";
const base = { runId: RUN, branchId: BRANCH, path: [], label: null, ts: "2026-11-07T10:00:00.000Z" };

function prisma() {
	const ev = (e: Record<string, unknown>) => ({ event: JSON.stringify({ ...base, ...e }) });
	return {
		investigation: {
			findMany: vi.fn(async () => [{ id: RUN, title: "Checkout slow", status: "running", kind: "chat", updatedAt: new Date(base.ts) }]),
			findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
				where.id === RUN
					? {
							id: RUN,
							title: "Checkout slow",
							status: "running",
							incidentId: INC,
							repositoryId: REPO,
							serviceId: SVC,
							scheduleId: SCH,
							summary: null,
						}
					: null,
			),
		},
		service: {
			findMany: vi.fn(async () => [{ id: SVC, name: "checkout-api", displayName: "Checkout" }]),
			findUnique: vi.fn(async () => ({
				id: SVC,
				name: "checkout-api",
				displayName: "Checkout",
				repositories: [{ repository: { fullName: "acme/shop", url: "https://github.com/acme/shop" } }],
			})),
		},
		repository: {
			findMany: vi.fn(async () => [{ id: REPO, fullName: "acme/shop", url: "https://github.com/acme/shop" }]),
			findUnique: vi.fn(async () => ({ id: REPO, fullName: "acme/shop", url: "https://github.com/acme/shop" })),
		},
		schedule: {
			findMany: vi.fn(async () => [{ id: SCH, name: "Nightly check", enabled: false }]),
			findUnique: vi.fn(async () => ({ id: SCH, name: "Nightly check", brief: "Check the pool", recurrence: "0 2 * * *" })),
		},
		attachment: {
			findMany: vi.fn(async () => [{ id: ATT, name: "app.log", mimeType: "text/plain" }]),
			findUnique: vi.fn(async () => ({ id: ATT, name: "app.log", mimeType: "text/plain", size: 20, investigationId: RUN })),
		},
		alert: {
			findMany: vi.fn(async () => [{ id: ALERT, title: "CheckoutSlow", status: "triggered" }]),
			findUnique: vi.fn(async () => ({
				title: "CheckoutSlow",
				status: "triggered",
				severity: "high",
				labels: '{"service":"checkout-api"}',
				description: "p99 above 2s",
				triggeredAt: new Date(base.ts),
				sourceUrl: "http://prom/graph",
			})),
		},
		pullRequest: {
			findMany: vi.fn(async ({ where }: { where?: { number?: number } }) => [
				{ repositoryId: null, repo: "acme/shop", number: 331, title: "Roll back the pool change", state: "open", url: "https://example.test/acme/shop/pull/331", investigationId: RUN },
			].filter((pr) => where?.number === undefined || pr.number === where.number)),
		},
		investigationEvent: {
			findMany: vi.fn(async () => [
				ev({
					kind: "artifact_published",
					seq: 3,
					artifact: { id: "a1", title: "Latency chart", html: "<p/>", at: base.ts },
				}),
				ev({ kind: "agent_step", seq: 4, text: "The pool ran out.", toolCalls: [] }),
				// A second run's gateway numbers its pages from a1 again.
				ev({
					kind: "artifact_published",
					seq: 9,
					artifact: { id: "a1", title: "Error budget", html: "<p/>", at: base.ts },
				}),
			]),
		},
	};
}

describe("RecordsProvider (#1024)", () => {
	let dir: string;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "pl-records-"));
		writeFileSync(join(dir, "pool.ts"), "");
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	it("searches every kind it serves, grouped by kind", async () => {
		const p = new RecordsProvider(prisma() as never);
		const hits = await p.search("", {
			threadId: RUN,
			root: dir,
			kinds: REFERENCE_KINDS,
			limit: 50,
		});
		const kinds = new Set(hits.map((h) => h.ref.kind));
		for (const k of ["file", "thread", "service", "project", "schedule", "attachment", "artifact", "alert", "pull_request"])
			expect(kinds.has(k as never)).toBe(true);
		expect(kinds.has("incident")).toBe(false);
		expect(hits.find((h) => h.ref.kind === "pull_request")).toMatchObject({
			ref: { id: "local:pull_request:331", label: "#331 Roll back the pool change" },
			group: "Pull requests",
		});
		expect(hits.filter((h) => h.ref.kind === "artifact").map((h) => h.ref.id)).toEqual([
			`${RUN}/${BRANCH}:3`,
			`${RUN}/${BRANCH}:9`,
		]);
	});

	it("finds a thread older than the newest 50 by its acronym", async () => {
		const OLD = "6f738495-afb0-4bc2-93e4-5f6071829304";
		const row = (id: string, title: string) => ({ id, title, status: "completed", kind: "chat", updatedAt: new Date(base.ts) });
		const unrelated = Array.from({ length: 1000 }, (_, i) => row(`t-${i}`, `Other thread ${i}`));
		const p0 = prisma();
		const findMany = vi.fn(
			async (args: { where?: { title?: unknown; id?: { in?: string[] } }; skip?: number; take?: number; select?: Record<string, boolean> }) => {
				if (args.where?.id?.in) return args.where.id.in.includes(OLD) ? [row(OLD, "PR desk: Wave 1 review")] : [];
				if (args.skip !== undefined) return args.skip === 0 ? unrelated : [row(OLD, "PR desk: Wave 1 review")];
				if (args.where?.title) return [];
				return unrelated.slice(0, 50);
			},
		);
		const p = new RecordsProvider({ ...p0, investigation: { ...p0.investigation, findMany } } as never);

		const hits = await p.search("pdw", { threadId: RUN, root: null, kinds: ["thread"], limit: 50 });

		expect(hits.map((h) => h.ref.id)).toContain(OLD);
		expect(hits.find((h) => h.ref.id === OLD)?.ref.label).toBe("PR desk: Wave 1 review");
		expect(hits.filter((h) => h.ref.id === OLD)).toHaveLength(1);
	});

	it("finds a stored pull request by number only when requested", async () => {
		const db = prisma();
		const p = new RecordsProvider(db as never);
		const ctx = { root: null, limit: 10 };
		const hits = await p.byNumber(331, { ...ctx, kinds: ["pull_request"] });
		expect(hits.map((hit) => hit.ref.id)).toEqual(["local:pull_request:331"]);
		expect(await p.byNumber(332, { ...ctx, kinds: ["pull_request"] })).toEqual([]);
		expect(await p.byNumber(331, { ...ctx, kinds: ["thread"] })).toEqual([]);
	});

	it("snapshots each kind within bounds, naming the read tool only in scope", async () => {
		const p = new RecordsProvider(prisma() as never);
		const at = { threadId: RUN, root: dir };
		const snap = (kind: string, id: string) =>
			p.snapshot({ kind: kind as never, id, label: id }, at);
		expect(await snap("file", "pool.ts")).toMatchObject({ outOfScope: false, text: `File: ${join(dir, "pool.ts")}` });
		expect(await snap("file", "../../etc/passwd")).toMatchObject({ outOfScope: true });
		expect((await snap("thread", RUN))?.text).toContain("The pool ran out.");
		expect(await snap("service", SVC)).toMatchObject({
			outOfScope: false,
			text: expect.stringContaining("acme/shop"),
		});
		expect(await snap("project", REPO)).toMatchObject({ outOfScope: false });
		expect((await snap("schedule", SCH))?.text).toContain("Check the pool");
		expect(await snap("attachment", ATT)).toMatchObject({ readTool: "pl_attachment_read" });
		expect((await snap("artifact", `${RUN}/${BRANCH}:9`))?.text).toBe(
			`Artifact "Error budget" published in thread ${RUN}.`,
		);
		expect((await snap("artifact", `${RUN}/a1`))?.text).toBe(
			`Artifact "Latency chart" published in thread ${RUN}.`,
		);
		expect(await snap("artifact", `${RUN}/${BRANCH}:4`)).toBeNull();
		expect((await snap("alert", ALERT))?.text).toContain("p99 above 2s");
		expect(await snap("command", "review")).toBeNull();
	});

	it("keeps a path inside its root, and reads the last thing the agent said", () => {
		expect(insideRoot(dir, "a/b.ts")).toBe(join(dir, "a", "b.ts"));
		expect(insideRoot(dir, "../x")).toBeNull();
		expect(
			lastAnswer([
				{ ...base, kind: "agent_step", seq: 1, text: "first", toolCalls: [] },
				{ ...base, kind: "agent_step", seq: 2, text: " ", toolCalls: [] },
			]),
		).toBe("first");
		expect(lastAnswer([])).toBeNull();
	});
});

