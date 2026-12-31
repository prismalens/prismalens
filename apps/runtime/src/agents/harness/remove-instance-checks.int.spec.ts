// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** What HarnessService.removeInstance leaves of a login's readiness check, over a temp SQLite database. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 10_000 });

const mocks = vi.hoisted(() => ({ probeHarness: vi.fn() }));
vi.mock("../engine/index.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../engine/index.js")>()),
	probeHarness: mocks.probeHarness,
}));

const { PrismaService } = await import("../../store/prisma/prisma.service.js");
const { HarnessModelsService } = await import("./harness-models.service.js");
const { HarnessProbeService } = await import("./harness-probe.service.js");
const { HarnessService } = await import("./harness.service.js");

const answer = {
	id: "codex",
	outcome: "answers-acp",
	detail: "answers ACP",
	hard: false,
	servedModel: "served",
	effort: null,
	images: false,
	modelOptions: { "m-a": { options: [] } },
	modelCheck: { model: "m-a", outcome: "read" },
};

describe("HarnessService.removeInstance and the login's check", () => {
	let prisma: InstanceType<typeof PrismaService>;

	beforeAll(async () => {
		const { resolveMigrationsDir, runMigrations } = await import("../../store/migrator/index.js");
		await runMigrations({ migrationsDir: resolveMigrationsDir(), log: () => {} });
		prisma = new PrismaService();
		await prisma.$connect();
	});
	afterAll(async () => {
		await prisma?.$disconnect();
	});

	function host() {
		const models = new HarnessModelsService();
		const svc = new HarnessService(prisma, models, new HarnessProbeService(models));
		return { svc, models };
	}
	const saved = async () => (await prisma.setting.findUnique({ where: { key: "HARNESS_CHECKS" } }))?.value ?? "";
	const savedAgents = async () => Object.keys(JSON.parse((await saved()) || '{"agents":{}}').agents).sort();

	it("takes the removed login out of the saved HARNESS_CHECKS and keeps the others", async () => {
		const { svc } = host();
		const { id } = await svc.createInstance("codex", "Saved");
		mocks.probeHarness.mockResolvedValue(answer);
		await svc.check("codex", { model: "m-a" });
		await svc.check("codex", { instance: id, model: "m-a" });
		await vi.waitFor(async () => expect(await savedAgents()).toEqual(["codex", id].sort()));

		await svc.removeInstance(id);
		await svc["persisting"];

		expect(await saved()).not.toContain(id);
		expect(await savedAgents()).toEqual(["codex"]);
	});

	it("a check started before the removal and answering after it neither restores nor saves the login's check", async () => {
		const { svc, models } = host();
		const { id } = await svc.createInstance("codex", "Late");
		let finish!: (value: unknown) => void;
		mocks.probeHarness.mockReset();
		mocks.probeHarness.mockImplementation(
			() =>
				new Promise((resolve) => {
					finish = resolve;
				}),
		);
		const probing = svc.check("codex", { instance: id, model: "m-a" });
		await vi.waitFor(() => expect(mocks.probeHarness).toHaveBeenCalledTimes(1));

		await svc.removeInstance(id);
		finish(answer);
		await probing.catch(() => undefined);
		await svc["persisting"];

		expect(models.checked(id)).toBeNull();
		expect(await saved()).not.toContain(id);
	});
});
