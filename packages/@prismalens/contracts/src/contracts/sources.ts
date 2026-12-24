// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { z } from "zod";
import {
	ConnectSourceResponseSchema,
	GitAccessSchema,
	GitHostViewSchema,
	HostImagesToggleSchema,
	HostRepositoriesInputSchema,
	HostRepositoriesSchema,
	ProbeReportSchema,
	SourceDraftSchema,
} from "../schemas/index.js";
/** Git hosts: their credentials, tokens, repositories and images. */
import { oc } from "./access.js";

export const sourcesContract = {
	test: oc
		.route({
			method: "POST",
			path: "/sources/test",
			summary: "Probe a draft's address and credential without saving it",
			tags: ["sources"],
		})
		.meta({ access: "operate" })
		.input(SourceDraftSchema)
		.output(ProbeReportSchema),

	connect: oc
		.route({
			method: "POST",
			path: "/sources/connect",
			summary:
				"Save a draft: probed first unless saveUntested, and not saved when a required probe fails",
			tags: ["sources"],
		})
		.meta({
			access: "owner",
			refusal: "Only the owner can change git host credentials.",
		})
		.input(SourceDraftSchema)
		.output(ConnectSourceResponseSchema),

	gitAccess: oc
		.route({
			method: "GET",
			path: "/sources/git-access/{id}",
			summary: "Check a project's Git remote and host sign-in",
			tags: ["sources"],
		})
		.input(z.object({ id: z.string().uuid() }))
		.output(GitAccessSchema),

	gitHosts: oc
		.route({
			method: "GET",
			path: "/sources/git-hosts",
			summary:
				"Each git host's credentials, in the order a repository tries them",
			tags: ["sources"],
		})
		.input(z.object({}))
		.output(z.array(GitHostViewSchema)),

	hostRepositories: oc
		.route({
			method: "GET",
			path: "/sources/git-hosts/{host}/repositories",
			summary:
				"The repositories a git host's resolved credential can see, most recently pushed first",
			tags: ["sources"],
		})
		.input(HostRepositoriesInputSchema)
		.output(HostRepositoriesSchema),

	hostImages: oc
		.route({
			method: "GET",
			path: "/sources/host-images",
			summary: "Whether images from the git host are shown",
			tags: ["sources"],
		})
		.input(z.object({}))
		.output(HostImagesToggleSchema),

	setHostImages: oc
		.route({
			method: "PUT",
			path: "/sources/host-images",
			summary:
				"Turn images from the git host (logos, avatars, social previews) on or off",
			tags: ["sources"],
		})
		.meta({ access: "operate" })
		.input(HostImagesToggleSchema)
		.output(HostImagesToggleSchema),
};
