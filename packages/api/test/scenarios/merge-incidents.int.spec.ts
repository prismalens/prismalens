// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	eventually,
	type Incident,
	type Investigation,
	ScenarioApp,
} from "./support/scenario-app.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.setConfig({ testTimeout: 47_000 }); // slowest test 15548 ms; 3x, rounded up to the second, at least 5 s (#1154)

const pl = new ScenarioApp();
beforeAll(async () => {
	await pl.boot();
}, 60_000);
afterAll(async () => {
	await pl.dispose();
});

const finished = (runs: Investigation[]) =>
	runs.length > 0 && runs.every((r) => !["pending", "running"].includes(r.status));

interface Merged extends Incident {
	mergedIntoId?: string | null;
	mergedInto?: { id: string; number: number } | null;
	priorIncident?: { number: number } | null;
	services?: Array<{ name: string }>;
}
interface RunWorkspace {
	workspace?: { layout: string; repos: Array<{ services: string[] }> } | null;
}

describe("#673 w37: one incident across two services", () => {
	let target: Incident;
	let source: Incident;

	it("Given two services' alerts on two incidents, When the operator merges one into the other, Then every alert moves and the source ends linked to the target", async () => {
		target = await pl.storedAlertCase("books", "BooksSlow");
		source = await pl.storedAlertCase("orders", "OrdersErrors");
		expect(source.id).not.toBe(target.id);
		for (const i of [source, target]) {
			await pl.api(`/incidents/${i.id}/investigate`, { method: "POST", body: {} });
			await eventually(() => pl.investigations(i.id), finished, "the manual run to finish", 30_000);
		}

		const merged = await pl.api<Incident>(`/incidents/${source.id}/merge`, {
			method: "POST",
			body: { targetId: target.id },
		});
		expect(merged.id).toBe(target.id);

		const after = await pl.api<Merged>(`/incidents/${source.id}`);
		expect(after.status).toBe("closed");
		expect(after.mergedIntoId).toBe(target.id);
		expect(after.mergedInto?.number).toBe(target.number);
		expect(after.alerts).toEqual([]);
		const into = await pl.api<Merged>(`/incidents/${target.id}`);
		expect(into.alerts?.map((a) => a.externalId).sort()).toEqual(
			[target.id, source.id].sort(),
		);
		const timeline = await pl.api<unknown>(`/timeline?incidentId=${target.id}`);
		expect(JSON.stringify(timeline)).toContain(`Merged INC-${source.number}: 1 alert from orders`);
		const stats = await pl.api<{ total: number }>("/incidents/stats");
		expect(stats.total).toBe(1);
	}, 90_000);

	it("When the operator merges it again, or into an ended incident, Then it is refused", async () => {
		await expect(
			pl.api(`/incidents/${source.id}/merge`, { method: "POST", body: { targetId: target.id } }),
		).rejects.toThrow(/409/);
		await expect(
			pl.api(`/incidents/${target.id}/merge`, { method: "POST", body: { targetId: source.id } }),
		).rejects.toThrow(/409/);
		await expect(pl.api(`/incidents/${source.id}/investigate`, { method: "POST", body: {} })).rejects.toThrow(/409/);
	});

	it("When a run starts on the target, Then its workspace holds both services' repos", async () => {
		const started = await pl.api<{ investigationId: string }>(`/incidents/${target.id}/investigate`, {
			method: "POST",
			body: {},
		});
		const run = await eventually(
			() => pl.investigation(started.investigationId) as Promise<Investigation & RunWorkspace>,
			(i) => !["pending", "running"].includes(i.status),
			"the target's run to finish",
			30_000,
		);
		expect(run.workspace?.layout).toBe("multi");
		expect(run.workspace?.repos.flatMap((r) => r.services).sort()).toEqual(["books", "orders"]);
	}, 60_000);
});
