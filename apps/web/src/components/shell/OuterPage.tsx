// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ReactNode } from "react";
import { PrismaLensMark } from "@/components/icons/prismalens-mark";
import { TitleBarStrip } from "@/components/TitleBarStrip";

/** A page a link from outside opens, over the whole window: this browser may not be paired. */
export function OuterPage({
	title,
	mark,
	children,
}: {
	title: string;
	/** What stands beside PrismaLens here, such as the app that asks. */
	mark?: ReactNode;
	children: ReactNode;
}) {
	return (
		<div className="fixed inset-0 z-40 overflow-y-auto bg-canvas px-6 desktop:pt-(--header-h)">
			<TitleBarStrip />
			<div className="mx-auto flex min-h-full w-full max-w-sm flex-col justify-center py-8">
				<div className="mb-6 flex items-center gap-2.5 text-body font-semibold">
					<PrismaLensMark className="size-[18px]" />
					PrismaLens
				</div>
				{mark}
				<h1 className="wrap-anywhere text-display">{title}</h1>
				{children}
			</div>
		</div>
	);
}
