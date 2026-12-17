// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createContext } from "react";

export const SendTurn = createContext<
	((text: string) => Promise<unknown>) | null
>(null);
