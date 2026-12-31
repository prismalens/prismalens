// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { LayoutToggles } from "./LayoutToggles";
import { PageHeaderFrame, type PageHeaderProps } from "./PageHeaderFrame";

/**
 * A list screen's top row (study-v2 §2.5 rule 2): the area's title, its
 * controls, and the screen's own primary at the right, if it has one.
 */
export function PageHeader(props: PageHeaderProps) {
	return <PageHeaderFrame {...props} end={<LayoutToggles />} />;
}
