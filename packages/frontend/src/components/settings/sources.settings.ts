// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const gitHostsSignIn = define.setting({
	id: "gitHosts.signIn",
	page: "gitHosts",
	label: "Git hosts",
	sentence: "Check your sign-in for private repositories and pull requests.",
	also: "github gitlab bitbucket gh glab twg credential token",
});

export const sourcesSources = define.setting({
	id: "sources.sources",
	page: "sources",
	label: "Sources",
	sentence: "What a run reads before it starts.",
	also: "integrations github prometheus",
});
