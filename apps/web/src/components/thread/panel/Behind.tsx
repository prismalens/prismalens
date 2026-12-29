// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Problem } from "@/components/shared/State";

/** Under what was read before, once reading it again fails: it may no longer be so. */
export const Behind = ({ onRetry }: { onRetry: () => void }) => (
	<div className="shrink-0 px-3 pb-1">
		<Problem text="May be out of date" onRetry={onRetry} />
	</div>
);
