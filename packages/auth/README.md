# @musicociel/auth

Device tokens, opaque scoped grants, revocable access links, and principal
resolution for a LAN server.

```ts
import { createDeviceAuth } from "@musicociel/auth/server";

const auth = await createDeviceAuth({
  dataDir: "./data",
  shareRight: () => "share",
  manageRight: () => "manageRights",
});
```

Each browser receives a device token. Access links can be redeemed on multiple
devices, and grants are the union of the rights attached to those links.
Secrets are persisted in mode-0600 files so authorized sharers can show a link
again; they are never logged by this package. Old-format auth data is ignored,
not migrated.
