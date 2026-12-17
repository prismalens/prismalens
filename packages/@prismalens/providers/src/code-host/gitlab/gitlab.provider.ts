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
			"https://gitlab.com/-/user_settings/personal_access_tokens?name=PrismaLens&scopes=api,write_repository",
		fields: [
			{
				name: "token",
				label: "Token",
				description:
					"A personal, group or project access token with api and write_repository to push commits and open merge requests.",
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
					{ scope: "write_repository", why: "Clone and push commits." },
					{ scope: "api", why: "List projects and open merge requests." },
				],
				git: { user: "oauth2" },
			},
		],
	},
});
