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
	const request = vi.fn();
	const newer = new Date(Date.now() - 60_000).toISOString();
	const older = new Date(Date.now() - 3_600_000).toISOString();

	async function linkedIncident(name: string, number: number, subPath?: string) {
		const service = await prisma.service.create({ data: { name } });
		const repository = await prisma.repository.create({
			data: { sourceKind: "url", fullName: `acme/${name}`, url: `https://github.com/acme/${name}` },
		});
		await prisma.serviceRepository.create({
			data: { serviceId: service.id, repositoryId: repository.id, subPath },
		});
		return prisma.incident.create({
			data: { number, title: "5xx spike", serviceId: service.id, triggeredAt: new Date() },
		});
	}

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
	});

	afterAll(async () => {
		vi.unstubAllGlobals();
		await prisma.$disconnect();
	});

	it("lists GitHub deployments newest first in the incident change feed", async () => {
		const { id, serviceId } = await linkedIncident("checkout", 1);
		request.mockImplementation(async (url: string) =>
			url.includes("/statuses")
				? Response.json([{ state: "success", created_at: url.includes("/8/statuses") ? older : newer }])
				: Response.json([
						{ id: 8, sha: SHA, ref: "v2.0.1", environment: "production", created_at: older },
						{ id: 9, sha: SHA, ref: "v2.0.2", environment: "production", created_at: newer, creator: { login: "octo" } },
					]),
		);
		const result = await changes.forIncident(id, { limit: 10 });
		expect(result?.timeline.map((c) => [c.kind, c.tag, c.source, c.at])).toEqual([
			["deployment", "v2.0.2", "github", newer],
			["deployment", "v2.0.1", "github", older],
		]);
		expect(result?.deploy).toEqual(result?.timeline[0]);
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
		const { id } = await linkedIncident("monorepo", 2, "services/checkout");
		request.mockClear();
		const result = await changes.forIncident(id);
		expect(result?.timeline).toEqual([]);
		expect(request).not.toHaveBeenCalled();
	});
});
