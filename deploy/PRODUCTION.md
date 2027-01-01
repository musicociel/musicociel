# Internet-facing production deployment

This example runs Musicociel behind Traefik with public HTTPS. It uses the
file provider instead of mounting the Docker socket into Traefik, publishes
only ports 80 and 443, stores all application state in one named volume, and
reads secrets from files.

For a single server, use this example rather than the more advanced
[local-peer failover example](LOCAL_PEER.md).

## Prerequisites

- A server with Docker and Docker Compose.
- A DNS `A` record (and `AAAA` record when using IPv6) for the public name,
  for example `songs.example.org`, pointing at the server.
- Public TCP access to ports 80 and 443.
- A tagged Musicociel image. Do not deploy an unpinned `latest` image.
- An e-mail address for Let's Encrypt expiration notices.

The host name must be exact. Do not use a wildcard `Host` rule for a public
Musicociel service.

## Setup

Work in the `deploy` directory of a Musicociel checkout, or copy
`docker-compose.production.yml` and `config.production.example.yml` into an
empty directory.

Create the application configuration:

```sh
cp config.production.example.yml config.production.yml
```

Edit `config.production.yml` and replace `https://songs.example.org` with the
real public HTTPS URL. Keep `trustProxy: true`: Traefik is the only service
allowed to reach Musicociel in this deployment. Never enable `trustProxy`
while also publishing Musicociel's port 8080 to untrusted clients.

Create the cookie secret without a trailing newline:

```sh
mkdir -m 700 secrets
openssl rand -hex 32 | tr -d '\n' > secrets/cookie-secret
```

Create `.env`:

```sh
cat > .env <<'EOF'
COMPOSE_PROJECT_NAME=musicociel
MUSICOCIEL_HOST=songs.example.org
MUSICOCIEL_IMAGE=ghcr.io/musicociel/musicociel:0.1.0
ACME_EMAIL=admin@example.org
EOF
chmod 600 .env
```

Replace all three example values. `MUSICOCIEL_IMAGE` must be the image
reference and tag of the release being deployed.

### SMTP for account recovery

SMTP is optional, but without it users cannot receive e-mail verification or
password-reset messages. To enable it:

1. Uncomment and complete the `smtp` section in `config.production.yml`.
2. Uncomment both `smtp-password` blocks in `docker-compose.production.yml`:
   the service secret and the top-level secret.
3. Create the password file without exposing it in shell history and without a
   trailing newline. In Bash:

   ```sh
   read -rs -p 'SMTP password: ' smtp_password
   printf '%s' "$smtp_password" > secrets/smtp-password
   unset smtp_password
   echo
   ```

## Start and first sign-in

Start both services:

```sh
docker compose -f docker-compose.production.yml up -d
```

Follow Traefik's logs until the certificate is issued:

```sh
docker compose -f docker-compose.production.yml logs -f traefik
```

Then verify the public endpoint:

```sh
curl -I "http://songs.example.org/"
curl -I "https://songs.example.org/"
```

The HTTP response must redirect to HTTPS. The HTTPS response must include a
`Strict-Transport-Security` header from Traefik and Musicociel's security
headers such as `Content-Security-Policy` and `X-Frame-Options`.

While no administrator exists, Musicociel prints a one-use bootstrap link
valid for 15 minutes:

```sh
docker compose -f docker-compose.production.yml logs musicociel \
  | grep 'First-run admin bootstrap' | tail -1
```

Open that link promptly and create the first administrator account. If it
expires before use, restart the application and read the newly printed link:

```sh
docker compose -f docker-compose.production.yml restart musicociel
```

Do not send the bootstrap link through chat or e-mail.

## What the Traefik configuration does

`docker-compose.production.yml` configures Traefik to:

1. listen on public ports 80 and 443;
2. permanently redirect HTTP to HTTPS;
3. obtain and renew a Let's Encrypt certificate using the HTTP-01 challenge;
4. route exactly ``Host(`songs.example.org`)`` to the internal service
   `http://musicociel:8080`;
5. add `X-Forwarded-For`, `X-Forwarded-Proto`, and the other usual reverse
   proxy headers;
6. add HSTS (`Strict-Transport-Security`) at the HTTPS endpoint;
7. drop query parameters from access logs because invite, pairing, and recovery
   links can carry secrets there;
8. apply a broad per-client-IP rate limit to all requests and a stricter limit
   to authentication routes.

Musicociel emits the other browser hardening headers itself. Rate limits are
starting values, not universal values. If choirs connect through one venue
NAT address, legitimate users can share one apparent client IP; increase the
limits rather than exposing the application port directly.

The Musicociel service intentionally has no `ports:` entry. Do not publish
port 8080. `trustProxy: true` is safe only when untrusted clients cannot
bypass Traefik and choose their own forwarding headers.

## Backup and restore

Backups are required even when peer synchronization is used: synchronization
can replicate deletion or corruption. Stop the application so Git repositories
and auth state are consistent, copy the volume, then restart it.

Create a compressed backup:

```sh
mkdir -p backups
docker compose -f docker-compose.production.yml stop musicociel
docker run --rm \
  -v musicociel_data:/data:ro \
  -v "$PWD/backups:/backups" \
  alpine:3.23 \
  sh -c 'cd /data && tar czf "/backups/musicociel-data-$(date +%Y%m%d-%H%M%S).tgz" .'
docker compose -f docker-compose.production.yml start musicociel
```

The volume contains the admin/auth store, sessions, libraries, LFS objects,
and other server state. Keep `config.production.yml`, `.env`, and the secret
files in a separate secure backup. Schedule the backup command or use volume
snapshots, and copy backups to storage outside the server; a backup directory
on the same disk does not protect against server loss. The cookie secret is
required to keep existing signed-in sessions valid after restore, but losing
it is not data loss: users can sign in again.

Test restores regularly. To restore, first confirm the archive path, then:

```sh
docker compose -f docker-compose.production.yml stop musicociel
docker run --rm \
  -v musicociel_data:/data \
  -v "$PWD/backups:/backups:ro" \
  alpine:3.23 \
  sh -c 'rm -rf /data/* /data/.[!.]* /data/..?* 2>/dev/null || true; cd /data && tar xzf /backups/BACKUP_FILE.tgz'
docker compose -f docker-compose.production.yml start musicociel
```

Replace `BACKUP_FILE.tgz` with the real file name. This destroys the current
contents of the volume, so take a fresh backup first when any current state
matters.

## Upgrades and rollback

Before upgrading, create a backup. Then pin the new release tag in
`MUSICOCIEL_IMAGE` and run:

```sh
docker compose -f docker-compose.production.yml pull musicociel
docker compose -f docker-compose.production.yml up -d
```

Check the application and Traefik logs and test sign-in, library opening,
live sessions, Git access, and LFS media. To roll back, restore the backup
from before the upgrade and pin the previous image tag. Rolling back only the
image can fail if a newer release has already changed data formats.
