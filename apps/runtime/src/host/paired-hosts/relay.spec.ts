// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { OPERATE_SCOPE, OPERATOR_SCOPES, READ_SCOPE } from "../auth/index.js";
import { KEY_MISSING } from "../access/auth.guard.js";
import { CANNOT_VIEW } from "../access/route-access.js";
import { VIEW_ONLY } from "../access/owner.js";
import { routeFor } from "./far-routes.js";
import { FrameLine } from "./host-changes.js";
import { apiPath, NOT_THERE, refuseRelay, THERE_ONLY } from "./relay.js";

describe("apiPath", () => {
	it.each([
		["/threads/t1?limit=2", { path: "/threads/t1", search: "?limit=2" }],
		["//evil.example/threads", { path: "//evil.example/threads", search: "" }],
		["/threads/../settings", { path: "/settings", search: "" }],
		["/threads/%2e%2e/settings", { path: "/settings", search: "" }],
		["/../health", null],
		["/%2e%2e/health", null],
		["/..\\health", null],
		["", null],
		["@evil.example/x", null],
	])("reads %s as a path of that computer's API or nothing", (rest, placed) => {
		expect(apiPath(rest)).toEqual(placed);
	});
});

describe("routeFor", () => {
	it("prefers a route's own word over a parameter, and knows the plain reads", () => {
		expect([
			routeFor("GET", "/threads/feed")?.path,
			routeFor("GET", "/threads/t1")?.path,
			routeFor("GET", "/threads/t1/stream")?.path,
			routeFor("GET", "/images/abc")?.path,
		]).toEqual(["/threads/feed", "/threads/:id", "/threads/:id/stream", "/images/:key"]);
	});

	it("places no route for an unknown path, an empty step, another case or another method", () => {
		expect([
			routeFor("GET", "/nothing/here"),
			routeFor("GET", "/threads//stream"),
			routeFor("GET", "/THREADS/feed"),
			routeFor("PUT", "/threads/feed"),
		]).toEqual([null, null, null, null]);
	});
});

describe("refuseRelay", () => {
	const said = (method: string, path: string, scopes: readonly string[], holdsKey = true) => {
		try {
			refuseRelay(method, path, { scopes, holdsKey });
			return "passed on";
		} catch (e) {
			return (e as Error).message;
		}
	};

	it("holds this computer's device to the level of the route it asks of the other", () => {
		expect([
			said("GET", "/threads/t1", [READ_SCOPE]),
			said("POST", "/threads", [READ_SCOPE]),
			said("POST", "/threads", [READ_SCOPE, OPERATE_SCOPE]),
			said("GET", "/threads/t1", []),
		]).toEqual(["passed on", VIEW_ONLY, "passed on", CANNOT_VIEW]);
	});

	it("asks this computer's device for its key before anything above a read is passed on", () => {
		expect([
			said("GET", "/threads/t1", [READ_SCOPE], false),
			said("POST", "/threads", [READ_SCOPE, OPERATE_SCOPE], false),
		]).toEqual(["passed on", KEY_MISSING]);
	});

	it("passes on nothing of the owner's, no pairing, and no way on to a third computer", () => {
		expect([
			said("PUT", "/previews/paired-hosts", OPERATOR_SCOPES),
			said("GET", "/pairing/devices", OPERATOR_SCOPES),
			said("POST", "/pairing/redeem", OPERATOR_SCOPES),
			said("GET", "/hosts", OPERATOR_SCOPES),
			said("GET", "/hosts/other/threads/t1", OPERATOR_SCOPES),
		]).toEqual([THERE_ONLY, NOT_THERE, NOT_THERE, NOT_THERE, NOT_THERE]);
	});
});

describe("FrameLine", () => {
	const change = (seq: number, ...scope: string[]) => ({ cursor: `e.${seq}`, topics: ["threads" as const], scope });

	it("holds one merged change per computer, and a busy one takes turns with a quiet one", () => {
		const line = new FrameLine();
		line.change("busy", "1", change(1, "a"));
		line.change("quiet", "1", change(1, "q"));
		line.change("busy", "1", change(2, "b"));
		const first = line.take();
		line.change("busy", "1", change(3, "c"));
		expect([first, line.take(), line.take(), line.take()]).toEqual([
			{ host: "busy", epoch: "1", change: change(2, "a", "b") },
			{ host: "quiet", epoch: "1", change: change(1, "q") },
			{ host: "busy", epoch: "1", change: change(3, "c") },
			null,
		]);
	});

	it("sends a computer's state before any change, and only its latest", () => {
		const line = new FrameLine();
		line.change("a", "1", change(1, "x"));
		line.state("b", "1", "unreachable");
		line.state("b", "1", "ready", "e.4");
		expect([line.take(), line.take(), line.take()]).toEqual([
			{ host: "b", epoch: "1", state: "ready", cursor: "e.4" },
			{ host: "a", epoch: "1", change: change(1, "x") },
			null,
		]);
	});

	it("keeps a reset through later changes, at their cursor, and drops what an old pairing said", () => {
		const line = new FrameLine();
		line.change("a", "1", { reset: true, cursor: "e.5" });
		line.change("a", "1", change(6, "x"));
		expect(line.take()).toEqual({ host: "a", epoch: "1", change: { reset: true, cursor: "e.6" } });
		line.change("a", "1", change(7, "old"));
		line.change("a", "2", change(1, "new"));
		expect(line.take()).toEqual({ host: "a", epoch: "2", change: change(1, "new") });
	});
});
