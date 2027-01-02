// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { MessageSquare, Play, SquareTerminal } from "lucide-react";

// What each of these icons stands for; `one-sign.grit` refuses the script and terminal ones elsewhere.
// Constants, not re-exports: the bundler can't resolve a re-export of lucide from a lazy chunk.

/** A thread or schedule with no project. */
export const NoProjectSign = MessageSquare;
/** A script (a saved command), and the control that starts or resumes a run. */
export const PlaySign = Play;
/** The terminal: the place. An outside terminal app shows its own logo. */
export const TerminalSign = SquareTerminal;
/** A command: one thing that runs or ran. */
export const CommandSign = SquareTerminal;
