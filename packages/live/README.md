# @musicociel/live

Framework-agnostic live rooms over WebSocket with persistent plans/state,
caller-provided authorization and participant identity, and a reconnecting
browser client.

After authorization changes, call `refreshAccess`. Sockets that still have
join access receive an `accessChanged` message; sockets that lost it are closed.

```ts
import { createLiveServer } from "@musicociel/live/server";
const live = await createLiveServer({
  dataDir: "./data",
  canCreate: () => true,
});
```
