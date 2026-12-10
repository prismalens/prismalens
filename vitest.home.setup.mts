// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Runs before each test file: a home and an install root of its own under the run root.
import { mkdtempSync } from "node:fs";
import { join } from "node:path";

const root = process.env.PRISMALENS_TEST_ROOT;
if (!root)
	throw new Error(
		"PRISMALENS_TEST_ROOT is unset: vitest.home.global.mts must be this project's globalSetup",
	);
process.env.PRISMALENS_HOME = mkdtempSync(join(root, "home-"));
process.env.PRISMALENS_INSTALL_DIR = mkdtempSync(join(root, "install-"));
