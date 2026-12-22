// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { beforeEach, describe, expect, it } from "vitest";
import {
	lastSubject,
	onlyProject, rememberSubject, shortName,
	subjectMenu,
} from "./last-subject";

const projects = [
	{ id: "p1", name: "acme/shop" },
	{ id: "p2", name: "acme/api" },
];

beforeEach(() => localStorage.clear());

describe("subjectMenu", () => {
	it("puts the last-used project first and removes it from the projects group", () => {
		expect(subjectMenu(projects, "project:p2")).toEqual({
			first: { value: "project:p2", name: "acme/api" },
			projects: [{ id: "p1", name: "acme/shop" }],
		});
	});

	it("keeps the plain order when nothing was used or the used one is gone", () => {
		expect(subjectMenu(projects, null)).toEqual({
			first: null,
			projects,
		});
		expect(subjectMenu(projects, "project:gone")).toEqual({
			first: null,
			projects,
		});
	});
});

describe("rememberSubject", () => {
	it("stores a project and ignores a send with no subject", () => {
		rememberSubject({ kind: "project", repositoryId: "p1" });
		expect(lastSubject()).toBe("project:p1");
		rememberSubject({ kind: "none" });
		expect(lastSubject()).toBe("project:p1");
		rememberSubject({ kind: "project", repositoryId: "p2" });
		expect(lastSubject()).toBe("project:p2");
	});
});

describe("onlyProject", () => {
	it("names the one project when no subject is chosen", () => {
		expect(onlyProject([{ id: "r1" }], {})).toEqual({ id: "r1" });
	});
	it("names none with two projects, or once No project or a project is chosen", () => {
		expect(onlyProject([{ id: "r1" }, { id: "r2" }], {})).toBeUndefined();
		expect(onlyProject([{ id: "r1" }], { none: true })).toBeUndefined();
		expect(onlyProject([{ id: "r1" }], { project: "r9" })).toBeUndefined();
	});
});

describe("shortName", () => {
	const named = (...names: string[]) => names.map((name) => ({ id: name, name }));
	it("drops the owner, and keeps a name that has none", () => {
		expect(shortName("acme/shop", named("acme/shop", "acme/api"))).toBe("shop");
		expect(shortName("workbench", named("workbench"))).toBe("workbench");
	});
	it("keeps a name that ends in a slash whole", () => {
		expect(shortName("work/", named("work/"))).toBe("work/");
	});
	it("keeps the owner when two projects share the last part", () => {
		expect(shortName("acme/shop", named("acme/shop", "globex/shop"))).toBe(
			"acme/shop",
		);
	});
});
