// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import {
	runScope,
	runScopeKey,
	sharesAdmission,
	threadSubject,
} from "./run-scope.js";

describe("a thread's subject is apart from its admission lock (#1020)", () => {
	const schedule = { id: "r2", scheduleId: "s1", serviceId: "svc" };
	const project = { id: "r3", repositoryId: "repo" };
	const service = { id: "r4", serviceId: "svc" };
	const none = { id: "r5" };

	it("names the subject from the ids, the schedule first", () => {
		expect(threadSubject(schedule)).toBe("schedule");
		expect(threadSubject({ ...project, scheduleId: "s1" })).toBe("schedule");
		expect(threadSubject(project)).toBe("project");
		expect(threadSubject(service)).toBe("none");
		expect(threadSubject(none)).toBe("none");
	});

	it("keeps one live run per schedule; every other thread is its own unit", () => {
		expect(sharesAdmission(schedule)).toBe(true);
		expect(sharesAdmission(project)).toBe(false);
		expect(sharesAdmission(service)).toBe(false);
		expect(sharesAdmission(none)).toBe(false);
		expect(runScope(schedule)).toEqual({ scheduleId: "s1" });
		expect(runScope(project)).toEqual({ id: "r3" });
		expect(runScope(none)).toEqual({ id: "r5" });
	});

	it("never scopes an unlinked run by a null schedule", () => {
		expect(() => runScope({})).toThrow(/own id/);
	});

	it("gives two project threads on one project two keys", () => {
		expect(runScopeKey(schedule)).toBe("schedule:s1");
		expect(runScopeKey(project)).toBe("run:r3");
		expect(runScopeKey({ ...project, id: "r9" })).toBe("run:r9");
		expect(runScopeKey({})).toBe("run:");
	});
});
