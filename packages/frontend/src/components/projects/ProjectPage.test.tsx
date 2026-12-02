// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import {
	afterRepositoryLink,
	repositoryKeys,
} from "@/lib/api/hooks/use-repositories-orpc";
import { serviceKeys } from "@/lib/api/hooks/use-services-orpc";

const REPO = "00000000-0000-4000-8000-000000000001";
const SERVICE = "00000000-0000-4000-8000-000000000002";

describe("afterRepositoryLink (#1020)", () => {
	it("marks the project's own detail stale, so its page shows the new service", async () => {
		const queryClient = new QueryClient();
		queryClient.setQueryData(repositoryKeys.detail(REPO), { id: REPO });
		queryClient.setQueryData(serviceKeys.detail(SERVICE), { id: SERVICE });
		await afterRepositoryLink(queryClient, { id: REPO, serviceId: SERVICE });
		for (const key of [
			repositoryKeys.detail(REPO),
			serviceKeys.detail(SERVICE),
		])
			expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
	});
});
