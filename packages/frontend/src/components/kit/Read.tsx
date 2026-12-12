// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ReactNode } from "react";
import { Loading, Problem } from "@/components/shared/State";
import type { Read as ReadState } from "@/lib/api/read";

/**
 * Renders a read by what it knows: loading and failed through shared/State,
 * the caller's `empty` only for a fresh empty answer, `children` for data.
 */
export function Read<T>({
	read,
	failed,
	empty,
	loading = <Loading />,
	disabled = null,
	children,
}: {
	read: ReadState<T>;
	/** The problem line's sentence; never the raw server message. */
	failed: string;
	empty: ReactNode | ((data: T) => ReactNode);
	loading?: ReactNode;
	disabled?: ReactNode;
	children: (data: T) => ReactNode;
}) {
	const problem =
		read.status === "failed" ||
		(read.status === "ready" && read.refetch === "failed") ? (
			<Problem text={failed} onRetry={read.retry} />
		) : null;
	const state =
		read.status === "ready"
			? read.empty
				? read.refetch === "failed"
					? "failed"
					: "empty"
				: "ready"
			: read.status;
	return (
		<div
			className="contents"
			data-behaviour="read"
			data-state={state}
			data-failed={
				read.status === "failed" || read.status === "ready"
					? read.failed.join(" ") || undefined
					: undefined
			}
		>
			{read.status === "loading" && loading}
			{read.status === "disabled" && disabled}
			{state === "empty" &&
				read.status === "ready" &&
				(typeof empty === "function" ? empty(read.data) : empty)}
			{state === "ready" && read.status === "ready" && children(read.data)}
			{problem}
		</div>
	);
}
