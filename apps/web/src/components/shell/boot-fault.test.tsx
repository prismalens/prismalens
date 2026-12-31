// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { TitleBarStrip } from "@/components/TitleBarStrip";
import { FaultNotice } from "./Fault";

// index.html carries this markup for a page whose scripts never arrive (lib/boot-fault.ts).
// A change to the notice changes the file: run this test with `-u`.
it("boot-fault.html is the app's own notice, centred on the page", async () => {
	const html = renderToStaticMarkup(
		<div className="min-h-dvh bg-canvas text-text-1">
			<TitleBarStrip />
			<div className="flex min-h-dvh items-center justify-center">
				<FaultNotice place="boot" error={null} onRetry={() => {}} />
			</div>
		</div>,
	);
	expect(html).toContain(">Reload</button>");
	await expect(`${html}\n`).toMatchFileSnapshot("./boot-fault.html");
});
