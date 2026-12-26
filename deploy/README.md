# Hosting Musicociel with Docker

Musicociel publishes multi-arch images (`linux/amd64`, `linux/arm64`) to GitHub Container Registry:

```text
ghcr.io/musicociel/musicociel:latest
```

All persistent state lives in `/data`:

- `/data/config.yml` — optional server configuration (`publicUrl`, `admins`, `allowLocalSignup`, `oidc`)
- `/data/auth/` — devices, grants, groups, links, local accounts, sessions, and PATs
- `/data/libraries/` — managed Git song repositories

## Option 1: Standalone (local accounts + access links)

```bash
docker compose -f deploy/docker-compose.local.yml up -d
```

On first run (when no `server:admin` exists yet), check the container logs for the one-use 15-minute bootstrap admin link:

```bash
docker compose -f deploy/docker-compose.local.yml logs musicociel
```

Or create a local admin account directly via the CLI (using `--password-stdin` so the password does not appear in process arguments):

```bash
printf '%s\n' 'choose-a-strong-password' | \
  docker compose -f deploy/docker-compose.local.yml exec -T musicociel \
    node /app/bin/musicociel.js users add admin --admin --password-stdin
```

## Option 2: Hosted with Traefik (TLS) + Authelia (OIDC)

Traefik terminates TLS only (no `forwardAuth` middleware), so public QR/access links, `/join`, and git HTTP PATs work directly while Musicociel authenticates users via Authelia OIDC (Authorization Code + PKCE `S256`).

1. Copy `deploy/.env.example` to `deploy/.env` and set `MUSICOCIEL_HOST`, `AUTHELIA_HOST`, `ACME_EMAIL`, and `MUSICOCIEL_OIDC_AUTHELIA_SECRET`.
2. Add the OIDC client from `deploy/authelia/configuration.example.yml` to your Authelia `configuration.yml`.
3. Place `deploy/config.authelia.example.yml` at `/data/config.yml` inside the `musicociel_data` volume (adjusting `publicUrl`, `issuer`, and `admins`).
4. Start the stack:

```bash
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d
```

## Building locally (Docker or Podman)

```bash
docker build -t musicociel:local .
# or with Podman:
podman build --format docker -t musicociel:local .
```
