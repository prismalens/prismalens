// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { IncidentWithRelations } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import { incidentGroups, NO_SERVICE_LANE, otherServices } from "./service-lanes";

const svc = (id: string, name: string) => ({ id, name, displayName: null });
const inc = (
	id: string,
	services: { id: string; name: string; displayName: string | null }[],
): IncidentWithRelations =>
	({ id, services, service: null }) as unknown as IncidentWithRelations;

describe("incidentGroups", () => {
	it("puts each incident once, under its first service, No service last", () => {
		const groups = incidentGroups([
			inc("a", [svc("s2", "search"), svc("s1", "payments")]),
			inc("b", []),
			inc("c", [svc("s1", "payments")]),
		]);
		expect(groups.map((g) => g.name)).toEqual([
			"payments",
			"search",
			"No service",
		]);
		expect(groups[0]?.items.map((i) => i.id)).toEqual(["c"]);
		expect(groups[1]?.items.map((i) => i.id)).toEqual(["a"]);
		expect(groups[2]?.id).toBe(NO_SERVICE_LANE);
	});

	it("falls back to the incident's own service when the list carries none", () => {
		const one = {
			id: "x",
			service: { id: "s9", name: "api", displayName: "API Gateway" },
		} as unknown as IncidentWithRelations;
		expect(incidentGroups([one]).map((l) => l.name)).toEqual(["API Gateway"]);
	});

	it("shows a service's display name when it has one", () => {
		const a = inc("a", [
			{ id: "s1", name: "api-gateway", displayName: "API Gateway" },
		]);
		expect(incidentGroups([a]).map((l) => l.name)).toEqual(["API Gateway"]);
	});

	it("names the other services an incident touches", () => {
		const a = inc("a", [
			svc("s1", "checkout"),
			svc("s2", "payments"),
			svc("s3", "search"),
		]);
		expect(otherServices(a)).toEqual(["payments", "search"]);
	});
});
