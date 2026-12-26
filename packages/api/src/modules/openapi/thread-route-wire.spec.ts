// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createHash } from "node:crypto";
import { buildOpenApiSpec } from "./build-spec.js";

// The thread API includes 45 oRPC operations and one raw Nest stream, covered by the HTTP scenarios.
const routes = [
	["get", "/thread-records"],
	["get", "/threads/{id}"],
	["get", "/threads/{id}/status"],
	["patch", "/threads/{id}/status"],
	["get", "/threads/{id}/events"],
	["get", "/threads/{id}/window"],
	["get", "/threads/{id}/window/page"],
	["get", "/threads/{id}/window/index"],
	["get", "/threads/{id}/window/event"],
	["get", "/threads/{id}/turn-inputs/{inputId}"],
	["get", "/threads/{id}/search"],
	["post", "/threads/{id}/cancel"],
	["post", "/threads/{id}/messages"],
	["patch", "/threads/{id}/messages/{messageId}"],
	["delete", "/threads/{id}/messages/{messageId}"],
	["post", "/threads/{id}/messages/{messageId}/now"],
	["post", "/threads/{id}/messages/{messageId}/edit"],
	["put", "/threads/{id}/messages/{messageId}/edit"],
	["delete", "/threads/{id}/messages/{messageId}/edit"],
	["post", "/threads/{id}/messages/{messageId}/restore"],
	["post", "/threads/{id}/messages/{messageId}/again"],
	["post", "/threads/{id}/messages/{messageId}/dismiss"],
	["get", "/threads/{id}/line"],
	["get", "/threads/{id}/handoff"],
	["post", "/threads/{id}/asks/{askId}"],
	["post", "/threads/{id}/subagents/{sessionId}/cancel"],
	["get", "/threads/{id}/subagents/{sessionId}/events"],
	["post", "/threads/{id}/secrets/{requestId}"],
	["get", "/threads/{id}/blob"],
	["get", "/threads/{id}/tree"],
	["get", "/threads/{id}/diff"],
	["get", "/threads/{id}/changes"],
	["get", "/threads/{id}/changes/file"],
	["get", "/threads/{id}/changes/patch"],
	["post", "/threads/{id}/changes/revert"],
	["post", "/threads/{id}/resume"],
	["post", "/threads/{id}/compact"],
	["put", "/threads/{id}/auto-resume"],
	["post", "/threads/{id}/retry-now"],
	["get", "/threads/{runId}/workspaces"],
	["post", "/threads/{runId}/workspaces/remove"],
	["post", "/threads/{runId}/workspaces/open"],
] as const;

// Hash the schema payloads without route metadata.
function schemaDigest(value: unknown): string {
	const json = JSON.stringify(value, (_, item) =>
		item && typeof item === "object" && !Array.isArray(item)
			? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b, "en")))
			: item,
	);
	return createHash("sha256").update(json).digest("hex");
}

describe("OpenAPI thread route wire", () => {
	let spec: Awaited<ReturnType<typeof buildOpenApiSpec>>;
	beforeAll(async () => {
		spec = await buildOpenApiSpec([{ url: "/api", description: "test" }]);
	});

	it("documents exactly the signed contract methods and paths, keeps /restart and documents no /investigations or /incidents route", () => {
		const paths = spec.paths ?? {};
		const methods = ["get", "post", "patch", "delete", "put", "head", "options", "trace"] as const;
		const moved = Object.entries(paths).flatMap(([path, operations]) => {
			if (path !== "/thread-records" && !/^\/(?:threads\/\{|investigations(?:\/|$))/.test(path)) return [];
			return methods.flatMap((method) => {
				const tags = operations?.[method]?.tags ?? [];
				return tags.includes("investigations") || tags.includes("run-workspaces")
					? [[method, path]]
					: [];
			});
		});
		expect(moved.map((pair) => pair.join(" ")).sort()).toEqual(
			routes.map((pair) => pair.join(" ")).sort(),
		);
		expect(Object.keys(paths).filter((path) => /^\/investigations(?:\/|$)/.test(path))).toEqual([]);
		expect(Object.keys(paths["/restart"] ?? {})).toContain("get");
		expect(Object.keys(paths).filter((path) => /^\/incidents(?:\/|$)/.test(path))).toEqual([]);
	});

	it("keeps the request and response schemas at their signed paths", () => {
		const observed = routes.map(([method, path]) => {
			const operation = spec.paths?.[path]?.[method];
			return [method, path, operation ? schemaDigest({
				parameters: operation.parameters,
				requestBody: operation.requestBody,
				responses: operation.responses,
			}) : null];
		});
		expect(observed).toMatchSnapshot();
	});
});
