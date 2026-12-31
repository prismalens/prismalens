// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { SVGProps } from "react";

export function PrismaLensMark(props: SVGProps<SVGSVGElement>) {
	return (
		<svg aria-hidden="true" viewBox="0 0 112 112" {...props}>
			<rect width="112" height="112" rx="25" fill="#FF5028" />
			<path
				fill="#201A15"
				fillRule="evenodd"
				d="M27 90V23H59A25 25 0 0 1 59 73H49L27 95Z M47 48A12 12 0 1 0 71 48A12 12 0 1 0 47 48"
			/>
			<path fill="#FF5028" d="M20 78L57 41L62 46L20 88Z" />
		</svg>
	);
}
