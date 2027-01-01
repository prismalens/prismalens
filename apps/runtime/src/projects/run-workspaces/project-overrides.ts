// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type MemberOverride,
	MemberOverrideSchema,
	type ProjectOverride,
	ProjectOverrideSchema,
	readEach,
} from "@prismalens/wire";

/** Every value but `workIn`, which has a column of its own. */
const projectShape = () => {
	const { workIn: _, ...shape } = ProjectOverrideSchema.shape;
	return shape;
};
const project = (json: string | null) =>
	readEach(projectShape(), savedValues(json));
const member = (json: string | null) =>
	readEach(MemberOverrideSchema.shape, savedValues(json));

/** The values that can be read; a command that can't is empty, so nothing runs in its place. */
export const readProjectOverride = (json: string | null): ProjectOverride =>
	project(json).values;
export const readMemberOverride = (json: string | null): MemberOverride =>
	member(json).values;

/** The values someone saved that can't be read. */
export const unreadableInProject = (json: string | null) =>
	project(json).unreadable;
export const unreadableInMember = (json: string | null) =>
	member(json).unreadable;

/**
 * Everything saved, as it was saved: what an edit writes back with its own change. Text that is no
 * object stands under every key, in a form no value takes, so each reads as unreadable and none is lost.
 */
export function savedValues(json: string | null): Record<string, unknown> {
	if (!json) return {};
	let saved: unknown;
	try {
		saved = JSON.parse(json);
	} catch {
		saved = undefined;
	}
	if (saved === null) return {};
	if (typeof saved === "object" && !Array.isArray(saved))
		return saved as Record<string, unknown>;
	return Object.fromEntries(
		Object.keys(projectShape()).map((key) => [key, [[json]]]),
	);
}
