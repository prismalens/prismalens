// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 119 ms; 3x, rounded up to the second, at least 5 s (#1154)

const env = await vi.hoisted(async () => {
	const fs = await import("node:fs");
	const os = await import("node:os");
	const path = await import("node:path");
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "pl-deploys-"));
	process.env.PRISMALENS_HOME = path.join(root, "data");
	return { root };
});

const { PrismaService } = await import("../../core/prisma/prisma.service.js");
const { ChangeEventsService } = await import("./change-events.service.js");

const SHA = "b".repeat(40);

describe("deploy events (#854)", () => {
	let prisma: InstanceType<typeof PrismaService>;
	let changes: InstanceType<typeof ChangeEventsService>;
	let serviceId: string;
	let incidentId: string;
	const request = vi.fn();
	const WINDOW = { start: new Date(Date.now() - 86_400_000), end: new Date(Date.now() + 60_000) };

	beforeAll(async () => {
		const { resolveMigrationsDir, runMigrations } = await import(
			"@prismalens/database/migrator"
		);
		await runMigrations({ migrationsDir: resolveMigrationsDir(), log: () => {} });
		prisma = new PrismaService();
		await prisma.$connect();
		vi.stubGlobal("fetch", request);
		changes = new ChangeEventsService(prisma, {} as never, {
			resolveForUse: async () => ({ authorization: () => "Basic x" }),
		} as never);
		const service = await prisma.service.create({ data: { name: "checkout" } });
		serviceId = service.id;
		const incident = await prisma.incident.create({
			data: {
				number: 1,
				title: "5xx spike",
				serviceId,
				triggeredAt: new Date(),
			},
		});
		incidentId = incident.id;
	});

	afterAll(async () => {
		vi.unstubAllGlobals();
		await prisma.$disconnect();
	});

	it("keeps a GitHub deployment in the change feed", async () => {
		request.mockImplementation(async (url: string) =>
			url.includes("/statuses")
				? Response.json([{ state: "success", created_at: new Date(Date.now() - (url.includes("/8/statuses") ? 3_600_000 : 0)).toISOString() }])
				: Response.json([
						{
							id: 9,
							sha: SHA,
							ref: "v2.0.2",
							environment: "production",
							created_at: new Date().toISOString(),
							creator: { login: "octo" },
						},
						{ id: 8, sha: SHA, ref: "v2.0.1", environment: "production", created_at: new Date(Date.now() - 3_600_000).toISOString() },
					]),
		);
		await (
			changes as unknown as {
				pullDeploys(l: unknown, w: { start: Date; end: Date }): Promise<void>;
			}
		).pullDeploys({
			serviceId,
			serviceName: "checkout",
			repository: {
				sourceKind: "url",
				connectionId: null,
				url: "https://github.com/acme/checkout",
				fullName: "acme/checkout",
			},
		}, WINDOW);
		const row = await prisma.changeEvent.findUnique({
			where: { dedupeKey: "deploy:checkout:production:v2.0.2:succeeded" },
		});
		expect(row).toMatchObject({ type: "deployment", source: "github", serviceId });
		expect(JSON.parse(row?.metadata ?? "{}")).toEqual({
			version: "v2.0.2",
			environment: "production",
			status: "succeeded",
			source: "github",
			actor: "octo",
			url: null,
			sha: SHA,
			repo: "acme/checkout",
		});
	});

	it("does not give a subPath service every deployment of the repository", async () => {
		request.mockClear();
		await (
			changes as unknown as {
				pullDeploys(l: unknown, w: { start: Date; end: Date }): Promise<void>;
			}
		).pullDeploys({
			serviceId,
			serviceName: "checkout",
			subPath: "services/checkout",
			repository: {
				sourceKind: "url",
				connectionId: null,
				url: "https://github.com/acme/monorepo",
				fullName: "acme/monorepo",
			},
		}, WINDOW);
		expect(request).not.toHaveBeenCalled();
	});

	it("lists deploys in what changed, newest first", async () => {
		const result = await changes.forIncident(incidentId, { limit: 10 });
		const kinds = result?.timeline.map((c) => [c.kind, c.tag, c.source]);
		expect(kinds?.[0]).toEqual(["deployment", "v2.0.2", "github"]);
		expect(kinds?.[1]).toEqual(["deployment", "v2.0.1", "github"]);
		expect(result?.deploy?.kind).toBe("deployment");
	});
});
