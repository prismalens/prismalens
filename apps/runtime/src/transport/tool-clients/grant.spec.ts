// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AccessLevel } from "@prismalens/agent-host";
import { describe, expect, it } from "vitest";
import {
	type Grant,
	may,
	projectsOf,
	type ToolClientAction,
	type ToolClientTarget,
	UNUSED_DAYS,
	unusedAt,
} from "./grant.js";

const DAY = 86_400_000;
const NOW = new Date("2026-06-01T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const EARLIER = ago(1);
const SIGN_IN = "sign-in-1";
const ACTIONS: ToolClientAction[] = [
	"read",
	"start",
	"send",
	"stop",
	"organize",
];
const CHANGES: ToolClientAction[] = ["start", "send", "stop", "organize"];
const LEVELS: AccessLevel[] = [
	"supervised",
	"auto-edits",
	"auto",
	"full-access",
];
const OK = { ok: true };
const no = (code: string) => ({ ok: false, code });

function grant(over: Partial<Grant> = {}): Grant {
	return {
		signInId: SIGN_IN,
		offAt: null,
		allowedAt: ago(DAY),
		lastUsedAt: null,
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
const ask = (
	over: Partial<Grant> = {},
	action: ToolClientAction = "start",
	t: ToolClientTarget | null = target(),
	signInId = SIGN_IN,
) => may(grant(over), signInId, action, t, NOW);

describe("may", () => {
	it.each(ACTIONS)("passes %s under a right grant", (action) => {
		expect(ask({}, action)).toEqual(OK);
	});

	it.each(ACTIONS)("is off for %s once offAt is set", (action) => {
		expect(ask({ offAt: EARLIER }, action)).toEqual(no("off"));
	});

	it.each(ACTIONS)(
		"is off for %s when the grant has no sign-in or another one",
		(action) => {
			expect(ask({ signInId: null }, action)).toEqual(no("off"));
			expect(ask({}, action, target(), "sign-in-0")).toEqual(no("off"));
		},
	);

	it.each(ACTIONS)(
		"is off for %s 30 days after the last use, and passes one millisecond before",
		(action) => {
			const at = (lastUsedAt: Date) =>
				ask({ allowedAt: ago(90 * DAY), lastUsedAt }, action);
			expect(at(ago(30 * DAY - 1))).toEqual(OK);
			expect(at(ago(30 * DAY))).toEqual(no("off"));
			expect(at(ago(30 * DAY + 1))).toEqual(no("off"));
		},
	);

	it.each(ACTIONS)(
		"is off for %s 30 days after the Allow of a grant never used, and passes one millisecond before",
		(action) => {
			const at = (allowedAt: Date) => ask({ allowedAt }, action);
			expect(at(ago(30 * DAY - 1))).toEqual(OK);
			expect(at(ago(30 * DAY))).toEqual(no("off"));
			expect(at(ago(30 * DAY + 1))).toEqual(no("off"));
		},
	);

	it("counts a recent use over an old Allow", () => {
		expect(ask({ allowedAt: ago(300 * DAY), lastUsedAt: ago(DAY) })).toEqual(
			OK,
		);
	});

	it("counts the last use, not the Allow, once the grant was used", () => {
		expect(ask({ allowedAt: ago(DAY), lastUsedAt: ago(31 * DAY) })).toEqual(
			no("off"),
		);
	});

	it.each(ACTIONS)(
		"answers not_found to %s outside the grant's projects, and passes inside them",
		(action) => {
			const projects = JSON.stringify(["p1", "p3"]);
			expect(ask({ projects }, action)).toEqual(OK);
			expect(ask({ projects }, action, target({ projectId: "p3" }))).toEqual(
				OK,
			);
			expect(ask({ projects }, action, target({ projectId: "p2" }))).toEqual(
				no("not_found"),
			);
			expect(ask({ projects }, action, target({ projectId: null }))).toEqual(
				no("not_found"),
			);
		},
	);

	it("reaches every project, and threads with no project, when projects is null", () => {
		expect(ask({}, "start", target({ projectId: "p2" }))).toEqual(OK);
		expect(ask({}, "start", target({ projectId: null }))).toEqual(OK);
	});

	it.each([
		"[]",
		"",
		"not json",
		"null",
		"true",
		"7",
		'"p1"',
		'{"p1":true}',
		'"[\\"p1\\"]"',
		'["p1",7]',
		'[["p1"]]',
	])("reaches nothing with the stored projects %j", (projects) => {
		expect(ask({ projects }, "read")).toEqual(no("not_found"));
		expect(ask({ projects }, "read", target({ projectId: null }))).toEqual(
			no("not_found"),
		);
	});

	it.each(CHANGES)("is view_only for %s unless the scope is work", (action) => {
		expect(ask({ scope: "view" }, action)).toEqual(no("view_only"));
		expect(ask({ scope: "Work" }, action)).toEqual(no("view_only"));
		expect(ask({ scope: "" }, action)).toEqual(no("view_only"));
		expect(ask({ scope: "work" }, action)).toEqual(OK);
	});

	it("lets a read pass whatever the scope and level", () => {
		const high = target({ level: "full-access" });
		expect(ask({ scope: "view", level: "supervised" }, "read", high)).toEqual(
			OK,
		);
		expect(
			ask({ scope: "bogus", level: "bogus" }, "read", target({ level: null })),
		).toEqual(OK);
		expect(ask({ level: "bogus" }, "read", null)).toEqual(OK);
	});

	describe.each(["start", "send"] as const)("the level held to %s", (action) => {
		const table = LEVELS.flatMap((granted, g) =>
			LEVELS.map((wanted, w) => ({
				granted,
				wanted,
				verdict: w > g ? no("above_level") : OK,
			})),
		);
		it.each(table)(
			"grant $granted, target $wanted",
			({ granted, wanted, verdict }) => {
				expect(
					ask({ level: granted }, action, target({ level: wanted })),
				).toEqual(verdict);
			},
		);

		it.each(LEVELS)(
			"counts a target with no level, and no target, as full-access under a %s grant",
			(granted) => {
				const verdict = granted === "full-access" ? OK : no("above_level");
				expect(
					ask({ level: granted }, action, target({ level: null })),
				).toEqual(verdict);
				expect(ask({ level: granted }, action, null)).toEqual(verdict);
			},
		);

		it.each(["", "bogus", "FULL-ACCESS"])(
			"lets no level pass under the unknown grant level %j",
			(level) => {
				expect(
					LEVELS.map((wanted) =>
						ask({ level }, action, target({ level: wanted })),
					),
				).toEqual(LEVELS.map(() => no("above_level")));
				expect(ask({ level }, action, null)).toEqual(no("above_level"));
			},
		);
	});

	it.each(["stop", "organize"] as const)(
		"does not hold %s to the level",
		(action) => {
			const low = { level: "supervised" };
			expect(ask(low, action, target({ level: "full-access" }))).toEqual(OK);
			expect(ask(low, action, target({ level: null }))).toEqual(OK);
			expect(ask({ level: "bogus" }, action, null)).toEqual(OK);
		},
	);

	describe("adding a project, which has no target", () => {
		const add = (over: Partial<Grant>) => ask(over, "add_project", null);

		it("passes under all projects, whatever the level", () => {
			expect(add({ projects: null })).toEqual(OK);
			expect(add({ projects: null, level: "supervised" })).toEqual(OK);
		});

		it.each(['["p1"]', "[]", "not json"])(
			"is some_projects under the stored projects %j",
			(projects) => {
				expect(add({ projects })).toEqual(no("some_projects"));
			},
		);

		it("is view_only for a grant that may only look, and off once it ended", () => {
			expect(add({ scope: "view" })).toEqual(no("view_only"));
			expect(add({ offAt: EARLIER })).toEqual(no("off"));
		});
	});

	describe("the first refusal that applies", () => {
		const bad: Partial<Grant> = {
			offAt: EARLIER,
			projects: "[]",
			scope: "view",
			level: "supervised",
		};
		it.each([
			["off", {}],
			["not_found", { offAt: null }],
			["view_only", { offAt: null, projects: null }],
			["above_level", { offAt: null, projects: null, scope: "work" }],
		])("is %s", (code, fixed) => {
			const high = target({ level: "full-access" });
			expect(ask({ ...bad, ...fixed }, "start", high)).toEqual(no(code));
		});
	});
});

describe("projectsOf", () => {
	it("gives null for every project and the stored ids for a named list", () => {
		expect(projectsOf(null)).toBeNull();
		expect(projectsOf('["p1","p2"]')).toEqual(["p1", "p2"]);
		expect(projectsOf("[]")).toEqual([]);
	});

	it.each(["", "not json", "null", "7", '"p1"', '{"p1":true}', '["p1",7]'])(
		"gives no project for the unreadable text %j",
		(stored) => {
			expect(projectsOf(stored)).toEqual([]);
		},
	);
});

describe("unusedAt", () => {
	it("is 30 days after the last use, or after the Allow when never used", () => {
		const allowedAt = new Date("2026-01-01T00:00:00.000Z");
		const lastUsedAt = new Date("2026-03-01T00:00:00.000Z");
		expect(UNUSED_DAYS).toBe(30);
		expect(unusedAt({ allowedAt, lastUsedAt: null })).toEqual(
			new Date("2026-01-31T00:00:00.000Z"),
		);
		expect(unusedAt({ allowedAt, lastUsedAt })).toEqual(
			new Date("2026-03-31T00:00:00.000Z"),
		);
	});
});
