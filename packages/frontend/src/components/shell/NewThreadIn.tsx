// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { KitPopover } from "@/components/kit/Popover";
import { Loading, Problem } from "@/components/shared/State";
import { useAllRepositories } from "@/lib/api/hooks/use-repositories-orpc";
import { lazyPart, useAfterFirstContent } from "@/lib/lazy";

const LABEL = "New thread in";

/** Its list is the picker's code, which the first paint leaves out (entry-budget.json). */
const Projects = lazyPart(
	() => import("./NewThreadInList").then((m) => m.loadNewThreadInList()),
	<Loading rows={3} />,
	{
		now: true,
		failed: (retry) => (
			<Problem text="The list did not load." onRetry={retry} />
		),
	},
);

/** New thread asks where first: the open thread's project is on top, so Enter takes it. */
export function NewThreadIn({
	trigger,
	hint,
	keys,
}: {
	trigger: ReactNode;
	hint?: string;
	keys?: string[];
}) {
	const [open, setOpen] = useState(false);
	const navigate = useNavigate();
	const repos = useAllRepositories({
		enabled: useAfterFirstContent(),
	});
	const go = (search: { project?: string; none?: boolean }) => {
		setOpen(false);
		void navigate({ to: "/new", search });
	};
	return (
		<KitPopover
			trigger={trigger}
			family="picker"
			label={LABEL}
			{...(hint
				? { hint, hintProps: { side: "right" as const, ...(keys && { keys }) } }
				: {})}
			open={open}
			// With no project to choose there is nothing to ask.
			onOpenChange={(o) =>
				o && repos.data?.data.length === 0 ? go({}) : setOpen(o)
			}
			dismiss="tab-out"
			contentProps={{
				// The list takes focus itself (its search); Radix would pull it to the content.
				onOpenAutoFocus: (e) => e.preventDefault(),
			}}
		>
			{open && !repos.settled && <Loading rows={3} />}
			{open && repos.settled && (
				<Projects
					label={LABEL}
					projects={repos.data?.data}
					failure={repos.failure}
					onPick={(id) => go(id ? { project: id } : { none: true })}
					onAdd={() => {
						setOpen(false);
						void navigate({
							to: "/settings",
							search: { tab: "projects", add: true },
						});
					}}
				/>
			)}
		</KitPopover>
	);
}
