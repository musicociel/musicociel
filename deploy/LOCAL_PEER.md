# Cooperating Local Peer Deployment (Single-URL Offline Failover)

This setup runs two cooperating Musicociel instances behind **one browser URL** (`https://songs.example.org`):

- **VPS Primary (`peer.role: "primary"`)**: Publicly reachable at `https://songs.example.org` and at a dedicated non-split-DNS sync hostname `https://primary.songs.example.org`.
- **Venue Local Peer (`peer.role: "local"`)**: Runs on a venue PC/mini-PC with **zero inbound internet ports**. Connects outbound to `https://primary.songs.example.org` for Git sync (`/api/peer/git/*`) and live session relay (`WS /api/peer/live`).

## 1. Shared Secrets (Out-of-Band)

Generate two secrets once and set them as environment variables on **both** servers (never commit them to Git):

```bash
# Shared HMAC key for stateless cookies and live failover snapshots (32+ bytes hex)
export MUSICOCIEL_COOKIE_SECRET="$(openssl rand -hex 32)"

# Shared peer sync & live relay bearer token
export MUSICOCIEL_PEER_TOKEN="$(openssl rand -hex 24)"
```

## 2. VPS Primary `config.yml`

```yaml
publicUrl: "https://songs.example.org"
peer:
  role: "primary"
  id: "vps-primary"
```

Expose both `songs.example.org` and `primary.songs.example.org` on the VPS reverse proxy.

## 3. Venue Local Peer

1. Copy `config.local-peer.example.yml` to `config.local-peer.yml` and update `publicUrl`, `peer.id`, and `peer.primaryUrl`.
2. Set `MUSICOCIEL_HOST`, `MUSICOCIEL_COOKIE_SECRET`, `MUSICOCIEL_PEER_TOKEN`, `ACME_DNS_PROVIDER`, `ACME_EMAIL`, and your DNS provider token in `.env`.
3. Start the stack:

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
    health_uri /server.json
    health_interval 3s
  }
}
```

### Option B — Static split-DNS (simplest when the venue box stays on)

Add a local DNS override on the venue router:

- `songs.example.org` → `<venue-box-LAN-IP>`
- Do **not** override `primary.songs.example.org` so outbound sync always reaches the VPS.
