# Faults

Things go wrong around a turn: a provider is overloaded, a sign-in has lapsed, the app restarts, a usage limit is reached. PrismaLens sorts every fault by what will make it go away, and that decides what it does. The same rule holds wherever something can fail, not only in a thread.

**Retry: it clears by itself in seconds.** An overloaded provider, a dropped connection, a short rate limit. The request is sent again, the wait doubling after each attempt, by one party only: the agent where it retries by itself, and PrismaLens, up to ten times, where it doesn't. PrismaLens never retries on top of an agent's own retries. Either way the conversation shows that it is retrying and which attempt it is on.

**Tell: only the person can clear it.** A lapsed sign-in, a refused request, an empty balance, a network that stays down, an agent that won't start. PrismaLens shows one error row with the cause and what to do next, and does nothing by itself.

**Help: an event PrismaLens can see will clear it.** A restart finishing, the app updating, a usage limit resetting. PrismaLens waits for the event, then acts on the person's behalf.

**The agent's own report decides the kind.** Where the agent states what went wrong (overloaded, rate limited, a usage limit and when it resets, sign-in required), that decides. A fault PrismaLens can't sort is Tell: one row with the agent's words as sent, never a guessed cause.

**The agent says when a sign-in is needed.** PrismaLens asks the agent whether it is signed in before it starts a session, listens for the agent reporting that a sign-in has lapsed, and takes the agent's sign-in-required error to mean that. It shows the account the agent reports using. The wording of an error is read only for an agent listed as sending none of these.

**A cut turn is resumed, whatever cut it.** A turn is cut when the app restarts or the agent process dies under it. Either way it is help: PrismaLens resumes the turn, up to three times in a row, the wait doubling each time. The count starts over once the turn makes progress, so a long turn isn't ended by unrelated cuts hours apart, and a turn that brings the app or the agent down every time it runs stops after three. Then it is Tell.

**An agent process that dies while idle shows nothing.** It starts again with the next message. An agent that won't start at all is Tell at once. The error row shows the exit code and the agent's last lines.

**Help is never a surprise.** While it waits, the thread says what it is waiting for and what it will do then. What it does appears in the conversation as a message. Where it waits, the person can cancel it before it happens. Apart from a cut turn, it acts once for a cause: when the fault comes back on a turn that help already took up, it becomes Tell.

**Safe to repeat is a separate question.** Once an agent has started acting on a message, sending that message again can run a command twice. A retry or a resume after that point doesn't resend it: it tells the agent what happened and to check what was already done before repeating anything.

**A fault can change kind.** A retry that runs out becomes Help when an event is known to clear it, and Tell when none is.

**Age is not a kind.** How long ago a fault happened doesn't change what PrismaLens does about it.

**An error shows once.** It carries its cause and what to do next, and a thread never stays "working" after a failure.
