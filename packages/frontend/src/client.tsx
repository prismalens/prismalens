// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { StartClient } from "@tanstack/react-start/client";
import { StrictMode, startTransition } from "react";
import { hydrateRoot } from "react-dom/client";
import { ConnectionError } from "@/lib/api/orpc-client";
import { installChunkLoader, isChunkUnavailable } from "@/lib/chunk-load";

// Before any chunk loads: a restart or an upgrade mid-session never breaks a part of the page.
installChunkLoader();

// Start's default entry, plus one rule: a first load that cannot reach the server shows the
// error page by design (`throwOnError` in `router.tsx`), so that caught error is not logged.
startTransition(() => {
	hydrateRoot(
		document,
		<StrictMode>
			<StartClient />
		</StrictMode>,
		{
			onCaughtError: (error) => {
				if (error instanceof ConnectionError || isChunkUnavailable(error))
					return;
				console.error(error);
			},
		},
	);
});
