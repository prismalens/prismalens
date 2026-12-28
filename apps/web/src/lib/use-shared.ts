// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { replaceEqualDeep } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

/** `next`, keeping each part of the previous value it deep-equals, so unchanged steps keep identity (#874). */
export function useShared<T>(next: T): T {
	// Written after commit, never in render: a discarded render must not leave its input behind.
	const last = useRef({ next, shared: next });
	const shared =
		last.current.next === next
			? last.current.shared
			: replaceEqualDeep(last.current.shared, next);
	useEffect(() => {
		last.current = { next, shared };
	});
	return shared;
}
