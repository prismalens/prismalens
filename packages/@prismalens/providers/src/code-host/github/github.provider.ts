// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineCodeHost } from "../family.ts";

// REST takes `Bearer`: https://docs.github.com/en/rest/authentication/authenticating-to-the-rest-api
export const github = defineCodeHost({
	id: "code-host.github",
	family: "code-host",
	name: "GitHub",
	mark: { brand: "github" },
	order: 10,
	entryPoints: ["settings.sources", "projects.add"],
	stored: [
		{
			column: "Integration.templateId",
			value: "git-host-token",
			where: { field: "config.host", value: "github.com" },
		},
	],
	facts: {
		installCli: "https://cli.github.com/",
		cli: "gh",
		host: "github.com",
		api: {
			cloud: "https://api.github.com",
			selfManaged: "https://{host}/api/v3",
		},
		tokenPage:
			"https://github.com/settings/personal-access-tokens/new?name=PrismaLens&contents=read&pull_requests=read",
		fields: [
			{
				name: "token",
				label: "Token",
				description:
					"A fine-grained token with Contents: read and Metadata: read on the repositories your runs read.",
				secret: true,
				required: true,
			},
		],
	},
	auth: {
		schemes: [
			{
				id: "token",
				label: "Token",
				apply: { bearer: "{{token}}" },
				fields: {},
				scopes: [
					{ scope: "Contents: read", why: "Clone the repository." },
					{ scope: "Metadata: read", why: "List repositories to pick from." },
				],
				git: { user: "x-access-token" },
			},
		],
	},
});
