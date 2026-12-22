// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ScenarioApp } from "./support/scenario-app.js";

// Scenario boot dominates; matches the other scenario files (#1154).
vi.setConfig({ testTimeout: 53_000 });

const pl = new ScenarioApp();

const loop = async () => {
	const { DispatchService } = await import("../../src/infrastructure/dispatch/dispatch.service.js");
	return pl.resolve<InstanceType<typeof DispatchService>>(DispatchService)!["dispatcher"];
};

beforeAll(async () => {
	await pl.boot();
	await (await loop()).stop();
}, 60_000);
afterAll(async () => {
	const prisma = await pl.prisma();
	await prisma.job.deleteMany();
	await pl.dispose();
}, 60_000);

describe("POST /threads/:id/fork on a thread linked to an incident", () => {
	it("creates a child thread whose parent is the incident-linked thread", async () => {
		const prisma = await pl.prisma();
		const incident = await prisma.incident.create({ data: { number: 4242, title: "orders are slow" } });
		const parent = await prisma.investigation.create({
			data: {
				kind: "chat",
				status: "completed",
				title: "incident parent",
				lastTurnOutcome: "answered",
				incidentId: incident.id,
			},
		});

		const res = await pl.fetchAs("POST", `/threads/${parent.id}/fork`, { mode: "fork", text: "Carry on" });
		const body = (await res.json()) as { investigationId: string };
		expect(res.status).toBe(200);

		const child = await prisma.investigation.findUniqueOrThrow({ where: { id: body.investigationId } });
		expect(child.id).not.toBe(parent.id);
		expect(child.parentId).toBe(parent.id);
	});
});
