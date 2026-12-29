# Cooperating Local Peer Deployment (Single-URL Offline Failover)

This setup runs two cooperating Musicociel instances behind **one browser URL** (`https://songs.example.org`):

- **VPS Primary (`peer.role: "primary"`)**: Publicly reachable at `https://songs.example.org` and at a dedicated non-split-DNS sync hostname `https://primary.songs.example.org`.
- **Venue Local Peer (`peer.role: "local"`)**: Runs on a venue PC/mini-PC with **zero inbound internet ports**. Connects outbound to `https://primary.songs.example.org` for Git sync (`/api/peer/git/*`) and live session relay (`WS /api/peer/live`).

## 1. Secret Files

Secrets are read from files; `config.yml` holds only their paths. Never commit these files to Git. Each file contains exactly the secret: a newline at the end would make it wrong, so the commands below remove it.

```bash
cd deploy  # Git ignores deploy/secrets/
mkdir -m 700 secrets
# Signs sign-in cookies and live failover snapshots: same file on every server.
openssl rand -hex 32 | tr -d '\n' > secrets/cookie-secret
# One token per venue, with its hash for the primary.
openssl rand -hex 32 | tr -d '\n' > secrets/venue-booth.token
sha256sum < secrets/venue-booth.token | cut -d ' ' -f 1 | tr -d '\n' > secrets/venue-booth.sha256
```

| File                 | Primary                       | Venue                   |
| -------------------- | ----------------------------- | ----------------------- |
| `cookie-secret`      | yes                           | yes                     |
| `venue-booth.token`  | no                            | yes, it sends the token |
| `venue-booth.sha256` | yes, it only checks the token | no                      |

Each file must be readable by the user running Musicociel. In the Docker image that is user 1000: `sudo chown 1000 secrets/*`.

## 2. VPS Primary `config.yml`

```yaml
publicUrl: "https://songs.example.org"
cookieSecretFile: "/run/secrets/cookie-secret"
peer:
  role: "primary"
  id: "vps-primary"
  peers:
    - id: "venue-booth"
      tokenHashFile: "/run/secrets/venue-booth.sha256"
```

### Several venues

Add one entry per venue under `peers`, each with its own `id` and token. Venues sync with the primary, never directly with each other. They all receive every synced library and account.

To cut a venue off, remove its entry and restart the primary. If its computer was stolen, also replace `cookie-secret` on every other server (this signs everyone out), and change the other secrets it held, such as the DNS provider token.

Expose both `songs.example.org` and `primary.songs.example.org` on the VPS reverse proxy.

### Optional: sync through a WireGuard tunnel

With a tunnel between both servers (here `10.8.0.1` for the primary and `10.8.0.2` for the venue), sync can use plain HTTP inside it and be closed to every other address:

```yaml
# Primary
peer:
  role: "primary"
  id: "vps-primary"
  peers:
    - id: "venue-booth"
      tokenHashFile: "/run/secrets/venue-booth.sha256"
      allowedIps: ["10.8.0.2/32"]
```

```yaml
# Venue
peer:
  role: "local"
  id: "venue-booth"
  tokenFile: "/run/secrets/peer-token"
  primaryUrl: "http://10.8.0.1:8080"
  allowHttp: true
```

- Make the primary's app port reachable on the tunnel address only, e.g. `ports: ["10.8.0.1:8080:8080"]` in Docker Compose, and connect to it directly, not through the reverse proxy.
- `allowedIps` checks the address that opens the connection and ignores `X-Forwarded-For`, which can be forged. Requests coming through the reverse proxy have the proxy's address, so they are refused too: don't list that address.
- Each venue has its own `allowedIps`. It covers all sync and live relay endpoints. The token is still required.
- Some container networks replace the source address. If the venue gets HTTP 403, check which address the primary sees.
- Set `allowHttp` only inside an encrypted tunnel: otherwise the token travels in clear text.
- `primary.songs.example.org` is then only needed for the failover proxy (option A below).

## 3. Venue Local Peer

1. Copy `config.local-peer.example.yml` to `config.local-peer.yml` and update `publicUrl`, `peer.id`, and `peer.primaryUrl`.
2. Put `cookie-secret`, the venue's token renamed `peer-token`, and your DNS provider's API token as `dns-api-token` in `deploy/secrets/`. The Compose file expects a Cloudflare token: for another provider, change `CF_DNS_API_TOKEN_FILE`.
3. Set `MUSICOCIEL_HOST`, `ACME_DNS_PROVIDER` and `ACME_EMAIL` in `.env`.
4. Start the stack (Docker Compose 2.23.1 or later):

```bash
docker compose -f deploy/docker-compose.local-peer.yml up -d
```

Because Traefik uses **DNS-01**, the venue box holds a real Let's Encrypt certificate for `songs.example.org` without opening port 80/443 to the internet, and the certificate stays valid throughout any internet outage.

## 4. Transparent Single-URL LAN Routing

Choose one option on the venue LAN so browsers always use `https://songs.example.org`:

### Option A — Local failover reverse proxy (instant switchover when the local PC is off)

Point venue DNS for `songs.example.org` to an always-on router/Pi running Caddy:

```caddyfile
songs.example.org {
  reverse_proxy https://local-pc.lan:443 https://primary.songs.example.org:443 {
    lb_policy first
    fail_duration 5s
    health_uri /ui.json
    health_interval 3s
  }
}
```

### Option B — Static split-DNS (simplest when the venue box stays on)

Add a local DNS override on the venue router:

- `songs.example.org` → `<venue-box-LAN-IP>`
- Do **not** override `primary.songs.example.org` so outbound sync always reaches the VPS.

## 5. What Syncs, and How Conflicts Resolve

All servers accept every change, with or without internet: songs, Git LFS files (such as audio), accounts, groups, rights, guest passes, invites, screens and libraries. While connected, a change is announced to the other servers, which sync right away. The `syncIntervalSec` timer (60 seconds by default) only catches missed announcements. After an outage, servers catch up on reconnection.

When both servers changed the same thing during an outage:

- Different records or fields: both changes are kept.
- Removed or disabled on one side, edited on the other: the removal wins.
- Same field changed on both sides: the primary wins.
- Password changed on both sides: the primary's password is kept and the user is signed out everywhere.
- Same username or library name created on both sides: the venue's one gets a `-<peer.id>` suffix.
- Same line of a song edited on both sides: the primary's version is kept and the venue's is saved in a `conflict/<peer.id>/<date>` branch on the primary.

Limits:

- During an outage, a right removed on one server still works on the other, and a one-use link can be used once on each.
- Start every server with the same configuration, including `--lib`. A library is identified by its name: one opened with `--lib` on one server and created in the app on another is the same library, so its songs and rights sync. It is public on the server that uses `--lib`.
- Accounts are matched by OIDC provider `id`: the same `id` must mean the same issuer on every server.
- A `--lib` library that is a subfolder of a larger Git repository is not synced, because that would copy the whole repository.
- A `--lib` library whose Git hooks folder (`core.hooksPath`) is inside the library is not synced, because a synced file could then run as a program on the server.
- A live session ended on one server during an outage continues on the other until they reconnect, then ends there too.
- Signing out on one server does not end that session on the other. Changing the password does.
- A password-reset or email-verification link works only on the server that sent it.
- A venue's token gives full control of accounts on all servers: keep it as safe as an admin password.
