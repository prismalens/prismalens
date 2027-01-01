# The message queue

**Messages wait in one queue.** A message sent to a working or stopped thread is stored in that thread's queue, whoever sent it, and goes in the order stored. Where the agent can take a message while it works, a waiting message reaches it at its next step, without stopping the turn. Where it can't, the message waits for the turn to end and is its own turn. Send now, on any waiting message, stops the turn and sends that message at once.

**Waiting messages can be changed.** They show above the message box, where the person can edit, withdraw or reorder them, and they are still there after a restart. The queue has no length limit.

**A Stop holds the queue.** A Stop, or a failure only the person can clear, holds the queue: the waiting messages stay and none goes by itself. The queue moves again when the person presses Send now on one of them or sends a new message. A Stop names the message it was pressed for, which a run taken up again keeps, so one that arrives as the next message starts stops nothing.

**A prompt that went out is never sent again by itself**, except by a retry or a resume that the conversation shows ([faults](faults.md)).

**Every message says who sent it.** Only the sending code sets its typed origin. A header line tells the agent when the sender isn't the user, and the person's own message always goes without one, however long it waited; a lone or scheduled slash command runs bare; a batched one goes as headed text.
