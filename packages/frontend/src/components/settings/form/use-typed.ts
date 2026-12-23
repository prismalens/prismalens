// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useEffect, useRef, useState } from "react";

/** Typed text held until Enter or leaving the field; Escape goes back to the saved value. */
export function useTyped(saved: string, commit: (typed: string) => boolean) {
	const [typed, setTyped] = useState(saved);
	const editing = useRef(false);
	useEffect(() => {
		if (!editing.current) setTyped(saved);
	}, [saved]);
	const settle = () => {
		if (commit(typed)) editing.current = false;
	};
	return {
		value: typed,
		change: (v: string) => {
			editing.current = true;
			setTyped(v);
		},
		settle,
		revert: () => {
			editing.current = false;
			setTyped(saved);
		},
	};
}
