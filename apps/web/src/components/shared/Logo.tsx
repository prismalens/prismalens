// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CSSProperties } from "react";
import { type Brand, brandUrl } from "@/assets/brands";
import { type FactId, fact as factAttr } from "@/components/kit/fact";
import { MARK_SIZE, type MarkSize } from "@/components/shared/mark-size";
import { cn } from "@/lib/utils";

export function Logo({
	integration,
	brand,
	size,
	fact,
}: {
	integration?: boolean;
	brand: Brand;
	size: MarkSize;
	/** The fact it shows on the screen (`registry/closed/fact.ts`), for an agent's own mark. */
	fact?: FactId;
}) {
	// The shipped file is the background as it is; the theme only picks which of the owner's files.
	const style = {
		"--logo-light": `url("${brandUrl(brand, "light")}")`,
		"--logo-dark": `url("${brandUrl(brand, "dark")}")`,
		backgroundSize: brand.backgroundSize,
	} as CSSProperties;
	return (
		<span
			aria-hidden
			data-testid={integration ? undefined : "agent-logo"}
			data-brand-mark={integration ? brand.id : undefined}
			data-brand={brand.id}
			data-clear-space={brand.clearSpace}
			{...factAttr(fact)}
			style={style}
			className={cn(
				"inline-block shrink-0 bg-contain bg-center bg-no-repeat bg-(image:--logo-light) dark:bg-(image:--logo-dark)",
				MARK_SIZE[size],
			)}
		/>
	);
}
