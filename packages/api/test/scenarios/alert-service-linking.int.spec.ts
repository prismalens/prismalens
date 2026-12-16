// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 680 ms; 3x, rounded up to the second, at least 5 s (#1154)

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
}, 60_000);
afterAll(async () => {
	await pl.dispose();
}, 60_000);

const project = async (fullName: string) =>
	(await pl.prisma()).repository.create({
		data: { fullName, url: `/work/${fullName}`, sourceKind: "folder" },
	});

const deliver = (serviceName: string, title: string) =>
	fetch(pl.webhookUrl, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			authorization: `Bearer ${pl.webhookToken}`,
		},
		body: JSON.stringify({
			status: "firing",
			alerts: [{
				status: "firing",
				labels: { alertname: title, severity: "low", service: serviceName },
				startsAt: new Date().toISOString(),
			}],
		}),
	});

describe("An alert that names a project makes the project's service", () => {
	it("Given two projects whose folder names match, When an alert names each, Then each gets its own service and the second is named by its full name", async () => {
		const a = await project("team-a/api");
		const b = await project("team-b/api");

		const first = await deliver("team-a/api", "Boom in team-a/api");
		const second = await deliver("team-b/api", "Boom in team-b/api");
		expect([first.status, second.status]).toEqual([200, 200]);

		const prisma = await pl.prisma();
		const links = await prisma.serviceRepository.findMany({
			where: { repositoryId: { in: [a.id, b.id] } },
			include: { service: true },
		});
		const byRepo = Object.fromEntries(
			links.map((l) => [l.repositoryId, l.service.name]),
		);
		expect(byRepo).toEqual({ [a.id]: "api", [b.id]: "team-b/api" });
		expect(
			await prisma.serviceRepository.count({
				where: { service: { name: "api" } },
			}),
		).toBe(1);
	}, 60_000);

	it("Given an unlinked project, When eight first alerts for it arrive at once, Then all get the same service and it has one link", async () => {
		const shop = await project("team-c/shop");
		const titles = Array.from({ length: 8 }, (_, i) => `Checkout is failing ${i}`);

		const statuses = await Promise.all(
			titles.map(async (t) => (await deliver("team-c/shop", t)).status),
		);

		expect(statuses).toEqual(titles.map(() => 200));
		const prisma = await pl.prisma();
		const links = await prisma.serviceRepository.findMany({
			where: { repositoryId: shop.id },
			include: { service: true },
		});
		expect(links.map((l) => l.service.name)).toEqual(["shop"]);
		const alerts = await prisma.alert.findMany({
			where: { title: { in: titles } },
			select: { serviceId: true },
		});
		expect(alerts.map((a) => a.serviceId)).toEqual(
			titles.map(() => links[0]?.serviceId),
		);
	}, 60_000);
});
