// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../../../../..");
const threads = "packages/api/src/modules/threads/";
describe("Git credential ownership", () => {
 it("keeps machine credentials and CLI sign-in out of the action and writer @behaviour:exhaust-first#ladder", () => {
 const sources=["git-actions.service.ts","git-host-write.ts"].map(file=>readFileSync(join(root,threads,file),"utf8")).join("\n");
 expect(sources).not.toMatch(/process\.env|\b(GITHUB_TOKEN|GH_TOKEN|GITLAB_TOKEN|GLAB_TOKEN)\b|\b(gh|glab) auth\b|auth login/);
 });
});
