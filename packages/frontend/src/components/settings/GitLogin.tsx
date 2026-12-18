// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { StagedCommand } from "./StagedCommand";

export function GitLogin({
	cli,
	onEnd,
	onStage,
}: {
	cli: "gh" | "glab" | "twg";
	onEnd: () => void;
	onStage?: () => void;
}) {
	return (
		<StagedCommand
			agents={[]}
			command={
				cli === "gh"
					? "gh auth login --hostname github.com"
					: cli === "twg"
						? "twg setup bitbucket"
						: "glab auth login --hostname gitlab.com"
			}
			label="Sign in"
			accessibleLabel={
				cli === "gh"
					? "Sign in to GitHub"
					: cli === "twg"
						? "Sign in to Bitbucket"
						: "Sign in to GitLab"
			}
			testId={"sign-in-" + cli}
			onEnd={onEnd}
			onStage={onStage}
		/>
	);
}
