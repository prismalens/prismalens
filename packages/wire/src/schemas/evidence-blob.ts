// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { isSafeRepoPath } from "./evidence-blob-values.js";

/** A full object id; an abbreviation or a ref name never reaches git. */
export const CommitShaSchema = /* @__PURE__ */ lazySchema(() =>
	z
		.string()
		.regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, "A full lowercase commit sha"),
);

export const RepoPathSchema = /* @__PURE__ */ lazySchema(() =>
	z
		.string()
		.refine(isSafeRepoPath, "A path inside the repository, from its top"),
);
