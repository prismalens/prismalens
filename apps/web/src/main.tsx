// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { RouterProvider } from "@tanstack/react-router";
import { StrictMode, startTransition } from "react";
import { createRoot } from "react-dom/client";
import { ConnectionError } from "@/lib/api/orpc-client";
import { installChunkLoader, isChunkUnavailable } from "@/lib/chunk-load";
import { getRouter } from "@/router";

// Before any chunk loads: a restart or an upgrade mid-session never breaks a part of the page.
installChunkLoader();

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root");
const router = getRouter();

// A first load that cannot reach the server shows the error page by design (`throwOnError`
// in `router.tsx`), so that caught error is not logged.
startTransition(() => {
	createRoot(root, {
		onCaughtError: (error) => {
			if (error instanceof ConnectionError || isChunkUnavailable(error)) return;
			console.error(error);
		},
	}).render(
		<StrictMode>
			<RouterProvider router={router} />
		</StrictMode>,
	);
});
