// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { vi } from "vitest";
import { openHome } from "./packages/@prismalens/config/src/utils/home-marker.js";

export function openTestHome(dir: string) {
	const previous = process.env.PRISMALENS_HOME;
	vi.stubEnv("PRISMALENS_HOME", dir);
	openHome(dir);
	return {
		dir,
		restore: () => {
			if (previous === undefined) delete process.env.PRISMALENS_HOME;
			else process.env.PRISMALENS_HOME = previous;
		},
	};
}
