// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineCodeHost } from "../family.ts";

// REST takes `Bearer` or PRIVATE-TOKEN: https://docs.gitlab.com/api/rest/authentication/
export const gitlab = defineCodeHost({
	id: "code-host.gitlab",
	family: "code-host",
	name: "GitLab",
	mark: { brand: "gitlab" },
	order: 20,
	entryPoints: ["settings.sources", "projects.add"],
	stored: [
		{
			column: "Integration.templateId",
			value: "git-host-token",
			where: { field: "config.host", value: "gitlab.com" },
		},
	],
	facts: {
		installCli: "https://docs.gitlab.com/cli/#install-the-cli",
		cli: "glab",
		host: "gitlab.com",
		api: {
			cloud: "https://gitlab.com/api/v4",
			selfManaged: "https://{host}/api/v4",
		},
		claimsOtherHosts: true,
		tokenPage:
			"https://gitlab.com/-/user_settings/personal_access_tokens?name=PrismaLens&scopes=read_api,read_repository",
		fields: [
			{
				name: "token",
				label: "Token",
				description:
					"A personal, group or project access token with read_api and read_repository.",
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
					{ scope: "read_repository", why: "Clone the repository." },
					{ scope: "read_api", why: "List repositories to pick from." },
				],
				git: { user: "oauth2" },
			},
		],
	},
});
