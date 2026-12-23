// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AccessLevel } from "@prismalens/agent-host";
import { describe, expect, it } from "vitest";
import type { CallerOrigin } from "./caller.js";
import { type Grant, may, type ToolClientAction, type ToolClientTarget } from "./grant.js";

const NOW = new Date("2026-06-01T12:00:00.000Z");
const LATER = new Date(NOW.getTime() + 1);
const EARLIER = new Date(NOW.getTime() - 1);
const ACTIONS: ToolClientAction[] = ["read", "start", "send", "stop", "organize"];
const CHANGES: ToolClientAction[] = ["start", "send", "stop", "organize"];
const ORIGINS: CallerOrigin[] = ["terminal", "desktop", "unknown"];
const LEVELS: AccessLevel[] = ["supervised", "auto-edits", "auto", "full-access"];
const OK = { ok: true };
const no = (code: string) => ({ ok: false, code });

function grant(over: Partial<Grant> = {}): Grant {
	return {
		revokedAt: null,
		expiresAt: null,
		origins: JSON.stringify({ terminal: "allowed", desktop: "allowed", unknown: "allowed" }),
		scope: "work",
		projects: null,
		level: "full-access",
		...over,
	};
}
const target = (over: Partial<ToolClientTarget> = {}): ToolClientTarget => ({
	projectId: "p1",
	level: "supervised",
	...over,
});
const ask = (over: Partial<Grant> = {}, action: ToolClientAction = "start", t: ToolClientTarget | null = target(), origin: CallerOrigin = "terminal") =>
	may(grant(over), origin, action, t, NOW);

describe("may", () => {
	it.each(ACTIONS)("passes %s under a right grant", (action) => {
		expect(ask({}, action)).toEqual(OK);
	});

	it.each(ACTIONS)("refuses %s on a revoked grant", (action) => {
		expect(ask({ revokedAt: EARLIER }, action)).toEqual(no("revoked"));
	});

	it.each(ACTIONS)("refuses %s at and after the expiry moment, and passes it before", (action) => {
		expect(ask({ expiresAt: EARLIER }, action)).toEqual(no("expired"));
		expect(ask({ expiresAt: NOW }, action)).toEqual(no("expired"));
		expect(ask({ expiresAt: LATER }, action)).toEqual(OK);
	});

	it.each(ORIGINS)("lets an Allow for %s pass that origin and no other", (allowed) => {
		const origins = JSON.stringify({ [allowed]: "allowed" });
		expect(ORIGINS.map((o) => [o, ask({ origins }, "read", target(), o)])).toEqual(
			ORIGINS.map((o) => [o, o === allowed ? OK : no("needs_allow")]),
		);
	});

	it.each(ORIGINS)("refuses %s when the user refused it, whatever the others were answered", (refused) => {
		const origins = JSON.stringify({ terminal: "allowed", desktop: "allowed", unknown: "allowed", [refused]: "refused" });
		expect(ORIGINS.map((o) => [o, ask({ origins }, "read", target(), o)])).toEqual(
			ORIGINS.map((o) => [o, o === refused ? no("refused_by_user") : OK]),
		);
	});

	it.each([
		"",
		"not json",
		"null",
		"true",
		"7",
		'"allowed"',
		"[]",
		'["allowed"]',
		"{}",
		'{"terminal":true}',
		'{"terminal":"yes"}',
		'{"terminal":"Allowed"}',
		'{"terminal":["allowed"]}',
		'{"terminal":{"allowed":true}}',
		'{"terminal":null}',
	])("needs an Allow for the stored origins %j", (origins) => {
		expect(ask({ origins }, "read")).toEqual(no("needs_allow"));
	});

	it.each(ACTIONS)("answers not_found to %s outside the grant's projects, and passes inside them", (action) => {
		const projects = JSON.stringify(["p1"]);
		expect(ask({ projects }, action)).toEqual(OK);
		expect(ask({ projects }, action, target({ projectId: "p2" }))).toEqual(no("not_found"));
		expect(ask({ projects }, action, target({ projectId: null }))).toEqual(no("not_found"));
	});

	it("reaches every project, and threads with no project, when projects is null", () => {
		expect(ask({ projects: null }, "read", target({ projectId: "p2" }))).toEqual(OK);
		expect(ask({ projects: null }, "read", target({ projectId: null }))).toEqual(OK);
	});

	it.each(["[]", "", "not json", "null", "true", "7", '"p1"', '{"p1":true}', '"[\\"p1\\"]"'])(
		"reaches nothing with the stored projects %j",
		(projects) => {
			expect(ask({ projects }, "read")).toEqual(no("not_found"));
			expect(ask({ projects }, "read", target({ projectId: null }))).toEqual(no("not_found"));
		},
	);

	it.each(CHANGES)("is view_only for %s unless the scope is work", (action) => {
		expect(ask({ scope: "view" }, action)).toEqual(no("view_only"));
		expect(ask({ scope: "Work" }, action)).toEqual(no("view_only"));
		expect(ask({ scope: "" }, action)).toEqual(no("view_only"));
		expect(ask({ scope: "work" }, action)).toEqual(OK);
	});

	it("lets a view grant read, above its level too", () => {
		expect(ask({ scope: "view", level: "supervised" }, "read", target({ level: "full-access" }))).toEqual(OK);
		expect(ask({ scope: "view", level: "bogus" }, "read", target({ level: null }))).toEqual(OK);
	});

	describe.each(["start", "send"] as const)("the level held to %s", (action) => {
		const table = LEVELS.flatMap((granted, g) =>
			LEVELS.map((wanted, w) => ({ granted, wanted, verdict: w > g ? no("above_level") : OK })),
		);
		it.each(table)("grant $granted, target $wanted", ({ granted, wanted, verdict }) => {
			expect(ask({ level: granted }, action, target({ level: wanted }))).toEqual(verdict);
		});

		it.each(LEVELS)("counts a target with no level as full-access under a %s grant", (granted) => {
			expect(ask({ level: granted }, action, target({ level: null }))).toEqual(
				granted === "full-access" ? OK : no("above_level"),
			);
		});

		it.each(["", "bogus", "FULL-ACCESS"])("never passes under the unknown grant level %j", (level) => {
			expect(LEVELS.map((wanted) => ask({ level }, action, target({ level: wanted })))).toEqual(
				LEVELS.map(() => no("above_level")),
			);
		});

		it("never passes a null target above an unknown grant level", () => {
			expect(ask({ level: "bogus" }, action, null)).toEqual(no("above_level"));
		});

		// A call that names no target asks for no known level, so only the top grant covers it.
		it.each(["supervised", "auto-edits", "auto"] as const)("never passes a null target under a %s grant", (level) => {
			expect(ask({ level }, action, null)).toEqual(no("above_level"));
		});

		it("passes a null target under a full-access grant", () => {
			expect(ask({ level: "full-access" }, action, null)).toEqual(OK);
		});
	});

	it.each(["stop", "organize"] as const)("does not hold %s to the level", (action) => {
		expect(ask({ level: "supervised" }, action, target({ level: "full-access" }))).toEqual(OK);
		expect(ask({ level: "supervised" }, action, target({ level: null }))).toEqual(OK);
		expect(ask({ level: "bogus" }, action, null)).toEqual(OK);
	});

	describe("the first refusal that applies", () => {
		const bad: Partial<Grant> = {
			revokedAt: EARLIER,
			expiresAt: EARLIER,
			origins: "{}",
			projects: "[]",
			scope: "view",
			level: "supervised",
		};
		const high = target({ level: "full-access" });
		const refused = JSON.stringify({ terminal: "refused" });
		const allowed = JSON.stringify({ terminal: "allowed" });
		it.each([
			["revoked", {}],
			["expired", { revokedAt: null }],
			["needs_allow", { revokedAt: null, expiresAt: null }],
			["refused_by_user", { revokedAt: null, expiresAt: null, origins: refused }],
			["not_found", { revokedAt: null, expiresAt: null, origins: allowed }],
			["view_only", { revokedAt: null, expiresAt: null, origins: allowed, projects: null }],
			["above_level", { revokedAt: null, expiresAt: null, origins: allowed, projects: null, scope: "work" }],
		])("is %s", (code, fixed) => {
			expect(ask({ ...bad, ...fixed }, "start", high)).toEqual(no(code));
		});
	});
});
