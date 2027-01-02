# Chat

A thread is a conversation with one agent at a time. The user sends a message, the agent works through a turn, and the thread rests until the next message, a scheduled wake or a watched event. Every turn is recorded as a stream of canonical events, and the app derives the rest from it.

**A reply is shown while it is written, and stored once.** The agent's text and thinking become one event only at a tool call, an ask or the turn's end, and an event is never sent or stored twice.

**Text still being written travels beside the events, as a text frame.** A frame is the lane's whole text so far, released at Markdown block boundaries and scrubbed like an event; a trailing piece that could be the start of a secret is held back. A frame is never stored. The relay keeps only the latest per lane for a reader who joins late, and the page shows it in the place of the event that will carry it, until that event arrives.

**The ports for this text travel in the run's async context rather than through the run loop.** The text is transient and belongs to one run, and the loop's interface stays about what is stored.

**A turn is watched as it happens.** Sending shows a "Thinking" row at once, until the first text or step. Tool steps appear in order as they happen, and a working thread shows one working mark. A finished turn folds to one line with the time worked and the files edited, and opens on a click. Stop ends the current turn and only that turn, and keeps the text written so far. The message box never changes size or takes the focus by itself.

**The agent's plan shows in the thread's details box.** Where an agent reports a plan for its work, as a checklist or a document, the details box shows it and keeps it current as steps start and finish.

**An image the agent sends shows where it was sent.** It appears inline in the reply, and is there again after a reload like the text around it.

**An ask waits for its answer.** A permission ask shows a card with Approve and Decline. It stays until it is answered or the agent withdraws it, however long that takes, survives a reload, and shows even when the person has scrolled up. When the agent withdraws an ask, its card closes and the conversation says so. Only the card declines it: a message typed while it is open waits in the queue.

**Nothing is lost or shown twice.** Closing or killing the app loses no message. Reopening, reloading or reconnecting shows the full history as it was shown live, with nothing dropped and nothing repeated.

**Wakes resume threads.** A wake is a scheduled resume: after a usage limit resets, or when a schedule fires. Resuming after a usage limit is a [helper setting](README.md#settings), on to begin with. Compacting an idle conversation before the agent's prompt cache expires is another, off to begin with, for agents that support it. Stop pauses them until Continue. A wake after a usage limit is help, in the sense of [faults](faults.md).

**A message to a conversation left idle for long is sent like any other.** PrismaLens doesn't ask first.

**Editing a sent message goes back to it.** The file changes made after that message are undone, and the conversation continues from the edited message. The agent's session is taken back to that point where the agent can do it; where it can't, a fresh session is given the earlier conversation.

**PrismaLens writes a thread's title.** It starts as the opening of the first message, then a small model names the thread once. Writing titles is a helper setting, on to begin with; the person picks the model and can give it instructions. The agent can rename the thread, and the person's own rename is never replaced.

**The computer stays awake while a thread works.** That is a helper setting, on to begin with.

**Restarts.** A turn cut off by a restart resumes on its own once its old agent process is gone, however long ago it was cut. PrismaLens adds a message to the conversation that says what happened and tells the agent to check what was already done before repeating anything. If the agent was waiting on an ask, the ask comes back instead. No setting turns this off.

**Not every cut thread resumes.** Every cut thread resumes at once, except one the person settled or archived: that one is marked "didn't finish" with Continue and waits. When the same turn is cut three times in a row without progress, or the agent can't reopen its session, the turn is marked "didn't finish" with Continue; [faults](faults.md) has the rule.

**The agent's own copy of a conversation is left alone.** The agent keeps each conversation in its own store. PrismaLens closes the session when the agent process ends and never deletes it: deleting a thread removes it from PrismaLens only.

**No limits nobody asked for.** Nothing caps the number of turns, the messages waiting in a queue, how long a turn runs or how long an ask waits. Bounds that keep the app alive stay.
