// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type MemberOverride,
	MemberOverrideSchema,
	type ProjectOverride,
	ProjectOverrideSchema,
} from "@prismalens/contracts";

export function readProjectOverride(json: string | null): ProjectOverride {
	return ProjectOverrideSchema.safeParse(parsed(json)).data ?? {};
}

export function readMemberOverride(json: string | null): MemberOverride {
	return MemberOverrideSchema.safeParse(parsed(json)).data ?? {};
}

function parsed(json: string | null): unknown {
	try {
		return JSON.parse(json ?? "");
	} catch {
		return null;
	}
}
