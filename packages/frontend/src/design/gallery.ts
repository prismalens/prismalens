// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ReactNode } from "react";

/** One titled block of the state gallery (`/_design`), from fixtures only. */
export interface GallerySection {
	id: string;
	title: string;
	render: () => ReactNode;
}

/**
 * A fixture's own id (a thread's, a PR's): the registry reads `{ id: "…", title }` literals
 * as gallery states, so a fixture names its id through this and is not taken for one.
 */
export const fixtureId = (id: string) => id;
