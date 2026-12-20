// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineEntryPoint } from "../descriptor.ts";

export const settingsSources = defineEntryPoint({
	id: "settings.sources",
	family: "code-host",
	required: true,
	about:
		"Settings → Git hosts → Add a token: a code host's token form, checked before it is saved.",
	screen: "packages/frontend/src/components/settings/SourceConnectDialog.tsx",
});

export const projectsAdd = defineEntryPoint({
	id: "projects.add",
	family: "code-host",
	required: true,
	about:
		"Add project: a row per code host that connects it, then lists its repositories to pick from.",
	screen: "packages/frontend/src/components/projects/AddProjectDialog.tsx",
});
