// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { openHome } from "./apps/runtime/src/host/config/utils/home-marker.js";

export function openTestHome(dir: string) {
	const previous = process.env.PRISMALENS_HOME;
	process.env.PRISMALENS_HOME = dir;
	openHome(dir);
	return {
		dir,
		restore: () => {
			if (previous === undefined) delete process.env.PRISMALENS_HOME;
			else process.env.PRISMALENS_HOME = previous;
		},
	};
}
