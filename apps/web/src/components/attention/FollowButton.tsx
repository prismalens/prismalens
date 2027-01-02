// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Bell, BellOff, BellRing, Check } from "lucide-react";
import { Hint } from "@/components/shared/Hint";
import { Button } from "@/components/ui/button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { cn } from "@/lib/utils";
import { useThreadFollow } from "./thread-follow";

const LABEL = {
	watch: "Notifying when it finishes",
	mute: "Muted",
	none: "Notifications",
} as const;

export { useThreadFollow } from "./thread-follow";

/**
 * A thread's own notification choice (#1101 category 4 item 7): notify when this
 * running thread finishes, or mute it. Applies on every device.
 */
export function FollowButton({
	threadId,
	running,
}: {
	threadId: string;
	running: boolean;
}) {
	const { follow, choose } = useThreadFollow(threadId);
	const Icon =
		follow === "watch" ? BellRing : follow === "mute" ? BellOff : Bell;
	const label = LABEL[follow ?? "none"];
	return (
		<Menu>
			<Hint label={label}>
				<MenuTrigger
					render={<Button variant="text" size="icon" />}
					aria-label={label}
					className={follow === "watch" ? "text-accent" : undefined}
					data-testid="thread-follow"
					data-follow={follow ?? "none"}
				>
					<Icon className="size-4" aria-hidden />
				</MenuTrigger>
			</Hint>
			<MenuContent aria-label="Notifications">
				<MenuItem
					disabled={!running && follow !== "watch"}
					onSelect={() => choose("watch")}
					data-testid="follow-watch"
				>
					<Check
						className={cn("size-4", follow === "watch" ? "" : "invisible")}
						aria-hidden
					/>
					{running || follow === "watch"
						? "Notify me when this finishes"
						: "Notify when finished: not running"}
				</MenuItem>
				<MenuItem onSelect={() => choose("mute")} data-testid="follow-mute">
					<Check
						className={cn("size-4", follow === "mute" ? "" : "invisible")}
						aria-hidden
					/>
					Mute this thread
				</MenuItem>
			</MenuContent>
		</Menu>
	);
}
