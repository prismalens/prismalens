// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterContextProvider,
} from "@tanstack/react-router";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { UnreadProvider } from "@/components/attention/UnreadProvider";
import { Toaster } from "@/components/ui/toaster";
import { ThemeProvider } from "@/lib/providers/theme-provider";
import { AppFrame } from "./AppFrame";

// index.html carries this markup, so a slow link shows the app's frame before its scripts land.
// A change to the sidebar changes the file: run this test with `-u`.
it("boot-frame.html is the app's frame at / with nobody signed in", async () => {
	const router = createRouter({
		routeTree: createRootRoute(),
		history: createMemoryHistory({ initialEntries: ["/"] }),
	});
	const html = renderToStaticMarkup(
		<RouterContextProvider router={router}>
			<ThemeProvider>
				<QueryClientProvider client={new QueryClient()}>
					<Toaster>
						<UnreadProvider>
							<AppFrame />
						</UnreadProvider>
					</Toaster>
				</QueryClientProvider>
			</ThemeProvider>
		</RouterContextProvider>,
	);
	expect(html).toContain('data-testid="sidebar"');
	await expect(`${html}\n`).toMatchFileSnapshot("./boot-frame.html");
});
