// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, it } from "vitest";
import { resumedDetail } from "./restart";

const r = { stoppedAt: "2026-12-09T10:00:00Z", resumedAt: "2026-12-09T10:00:05Z" };

it("a resumed run's strip names what cut it and who resumed it (#981, #1334 L3)", () => {
	expect(resumedDetail({ ...r, by: "auto" })).toBe("Resumed after PrismaLens restarted");
	expect(resumedDetail({ ...r, by: "auto", cause: "agent_exit" })).toBe("Continued after its agent exited");
	expect(resumedDetail({ ...r, by: "operator", cause: "agent_exit" })).toBe("Resumed by you after its agent exited");
});
