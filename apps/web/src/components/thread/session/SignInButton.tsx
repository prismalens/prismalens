// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ReactElement } from "react";
import { CommandChip } from "@/components/kit/command-chip";
import { KitPopover } from "@/components/kit/Popover";
import { useCanStage, useRecheck } from "@/components/settings/StagedCommand";
import { useLayoutPrefs } from "@/hooks/use-layout-prefs";
import { terminalStore } from "@/lib/terminal/store";
import { useTerminalAvailability } from "@/lib/terminal/use-terminal-availability";
import type { ThreadLogin } from "@/lib/thread-login";

/**
 * Sign in for a signed-out agent (#1101 cat 23). On the host it stages this login's command in
 * a terminal tab whose end checks the login again (#1334 L6). A paired device can't open one,
 * so it shows the command to run on the host.
 */
export function SignInButton({
	login,
	trigger,
	then = "Retry",
}: {
	/** The login to sign in, with its own command. */
	login: ThreadLogin;
	/** The action that picks the thread up once signed in. */
	then?: "Retry" | "Resume";
	/** The button, from the surface it sits on (a dock strip or the run header). */
	trigger: (onClick?: () => void) => ReactElement;
}) {
	const { setBottomPanel } = useLayoutPrefs();
	const terminal = useTerminalAvailability();
	const recheck = useRecheck([login.agent], login.agentInstance);
	const line = `${login.command}; exit`;
	const canStage = useCanStage(line);
	const paired =
		terminal?.available === false && terminal.reason === "not-host";
	if (!paired)
		return trigger(() =>
			canStage
				? terminalStore.stage(line, { fresh: true, onEnd: recheck })
				: setBottomPanel(true),
		);
	return (
		<KitPopover
			trigger={trigger()}
			family="card"
			side="top"
			align="end"
			label="Sign in on the host"
		>
			<div className="flex flex-col gap-2 p-2.5" data-testid="sign-in-on-host">
				<p className="text-body text-text-2">
					Run this on the machine PrismaLens runs on. Once it is signed in,{" "}
					{then} picks the thread up where it stopped.
				</p>
				<CommandChip command={login.command} wrap testId="sign-in-command" />
			</div>
		</KitPopover>
	);
}
