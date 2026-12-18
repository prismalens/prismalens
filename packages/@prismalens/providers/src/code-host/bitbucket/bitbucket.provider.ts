// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineCodeHost } from "../family.ts";

// API tokens and access tokens both take `Bearer` and clone as x-token-auth:
// https://support.atlassian.com/bitbucket-cloud/docs/using-api-tokens/ and .../using-access-tokens/
export const bitbucket = defineCodeHost({
	id: "code-host.bitbucket",
	family: "code-host",
	name: "Bitbucket",
	mark: { brand: "bitbucket" },
	order: 30,
	entryPoints: ["settings.sources", "projects.add"],
	stored: [
		{
			column: "Integration.templateId",
			value: "git-host-token",
			where: { field: "config.host", value: "bitbucket.org" },
		},
	],
	facts: {
		host: "bitbucket.org",
		cli: "twg",
		installCli:
			"https://developer.atlassian.com/cloud/twg-cli/getting-started/installation/",
		api: { cloud: "https://api.bitbucket.org/2.0" },
		tokenPage: "https://id.atlassian.com/manage-profile/security/api-tokens",
		fields: [
			{
				name: "token",
				label: "Token",
				description:
					"An Atlassian API token with read:repository:bitbucket and read:workspace:bitbucket, or a workspace, project or repository access token with Repositories: read. To push and manage pull requests, also grant repository write and pull request read and write.",
				secret: true,
				required: true,
			},
			{
				name: "workspace",
				label: "Workspace",
				description:
					"The workspace ID from its URL. An access token needs it; an API token lists every workspace without it.",
				placeholder: "acme",
				secret: false,
				required: false,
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
					{
						scope: "read:repository:bitbucket",
						why: "Clone and list repositories.",
					},
					{ scope: "read:workspace:bitbucket", why: "Find your workspaces." },
				],
				git: { user: "x-token-auth" },
			},
		],
	},
});
