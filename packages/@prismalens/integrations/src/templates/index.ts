// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AuthTemplate } from "../types.js";
import { gitHostToken } from "./git-host-token.js";
import { githubToken } from "./github.js";
import { isLegacyTemplateId } from "./legacy.js";

export { gitHostToken } from "./git-host-token.js";
export { githubToken } from "./github.js";
export { isLegacyTemplateId, LEGACY_TEMPLATE_IDS } from "./legacy.js";

const TEMPLATES = new Map<string, AuthTemplate>([
	[gitHostToken.id, gitHostToken],
	[githubToken.id, githubToken],
]);

export function getTemplate(id: string): AuthTemplate | undefined {
	const template = TEMPLATES.get(id);
	if (!template && !isLegacyTemplateId(id)) {
		console.warn(
			`Template '${id}' not found — connection may reference a removed template`,
		);
	}
	return template;
}

export function getAllTemplates(): AuthTemplate[] {
	return Array.from(TEMPLATES.values());
}
