# Deploying a new app on a new subdomain

**Server:** `45.129.39.251` · **User:** `admin` · inside Iran, behind Cloudflare.
**Authority split:** `docs/server.md` owns the machine, `docs/runbook.md` owns releases
and incidents, this file owns *adding a hostname*. Do not duplicate them here.

Written 2026-08-24, alongside the split that moved the customers app to
`online.vaghty.com` and the providers app to `biz.vaghty.com`. §7 is the specific
runbook for applying that change; §1–§6 are the general procedure for any new subdomain.

---

## 0. The one that cannot be undone

`deploy/snippets/security-headers.conf` sends:

```
Strict-Transport-Security "max-age=63072000; includeSubDomains; preload"
```

`includeSubDomains` is live on the apex. **Any browser that has ever loaded
`vaghty.com` will refuse plain HTTP to every `*.vaghty.com` name and offer no
click-through.** A new subdomain that serves one request over HTTP before its
certificate exists is not "temporarily broken" — it is unreachable for that visitor
until the HSTS entry expires, and `preload` means some browsers ship the rule without
ever having visited.

So the order in §1–§3 is not a suggestion. **Certificate before first serve. Always.**

---

## 1. DNS

Add an A record (and AAAA if the host has IPv6) for the new name, proxied through
Cloudflare.

```bash
dig +short new.vaghty.com          # must return the Cloudflare edge, not the origin
dig +short new.vaghty.com @1.1.1.1
```

Wait for it to resolve before touching certbot — a challenge against a name that does
not resolve fails and counts against Let's Encrypt's rate limit (5 failures per
account per hostname per hour).

**Cloudflare must be in "Full (strict)" SSL mode.** In "Flexible" the edge talks HTTP
to your origin, the origin redirects to HTTPS, and the result is a redirect loop that
looks like an nginx bug.

---

## 2. Certificate, before any vhost exists

Certbot needs port 80 to answer the HTTP-01 challenge, and Cloudflare must not be
proxying during issuance or the challenge reaches the edge instead of the origin.

Either **grey-cloud the record in Cloudflare during issuance**, or use the DNS-01
challenge. Then:

```bash
sudo certbot certonly --nginx -d new.vaghty.com
sudo certbot certificates | grep -A3 new.vaghty.com
```

Re-enable the Cloudflare proxy afterwards. Renewal runs from the systemd timer already
installed; confirm the new name is picked up:

```bash
sudo certbot renew --dry-run
```

---

## 3. The vhost

**Each frontend owns its own `nginx.conf`, in its own repo root.** They are the
authority; `docs/server.md` §10.5 is superseded by them.

| Host | Config |
|---|---|
| `vaghty.com` | `inotex/landing/nginx.conf` |
| `online.vaghty.com` | `customers/nginx.conf` |
| `biz.vaghty.com` | `providers/nginx.conf` |
| `admin.vaghty.com` | `admin/nginx.conf` |
| `api.vaghty.com` | `docs/server.md` §10.4 |

Copy the shared snippets once, then the vhost:

```bash
sudo cp /opt/vaghty/landing/deploy/snippets/*.conf /etc/nginx/snippets/
sudo cp /opt/vaghty/<app>/nginx.conf /etc/nginx/sites-available/<host>.conf
sudo ln -sfn ../sites-available/<host>.conf /etc/nginx/sites-enabled/<host>.conf
sudo nginx -t && sudo systemctl reload nginx
```

### Writing a new one

Copy the nearest existing file rather than starting blank — `customers/nginx.conf` for
a public SPA, `providers/nginx.conf` for an authenticated one — and keep these four
properties, each of which this project has already been bitten by:

1. **`include snippets/vaghty-headers.conf` in EVERY location that sets any
   `add_header` of its own.** `add_header` does not inherit into such a block, so a
   location that sets only `Cache-Control` silently ships with no CSP, no HSTS and no
   `nosniff` while the page above it looks hardened.
2. **The extension guard above the SPA fallback.** Anything with a file extension is a
   file, not a route:
   ```nginx
   location ~* \.(txt|xml|json|webmanifest|map|css|js|png|jpe?g|svg|webp|avif|ico|woff2?)$ {
       try_files $uri =404;
   }
   ```
   Without it, `try_files … /index.html` answers HTTP 200 with the app shell for
   `robots.txt`, the manifest and every missing image. That is a soft 404, and it is
   why the apex's `robots.txt` and `sitemap.xml` were invisible to Google for months.
3. **`location = /sw.js` with `no-cache`.** A cached service worker is a permanently
   stale app: the worker is what decides whether to fetch a newer bundle.
4. **No `gzip` directive.** It is applied at the http level; a second one in the same
   context makes nginx refuse to start.

For an authenticated app also set `X-Frame-Options: DENY` (restated in every location,
per rule 1) and serve `Disallow: /` inline from nginx so a stale build cannot ship a
permissive `robots.txt` over the top of it.

---

## 4. Build and publish

Each frontend has `deploy/deploy.sh`. They build, guard, and rsync:

```bash
cd /opt/vaghty/<app>
git pull
yarn install --immutable
./deploy/deploy.sh
```

The guard that matters is this one:

```bash
grep -rqIE '//localhost' dist/ && exit 1
```

`loadEnv` layers `.env.production` over `.env`, so an **absent or misnamed**
`.env.production` means the build reads the dev values, satisfies `vite.config.ts`'s
`REQUIRED_ENV`, builds green, and ships a bundle pointing at localhost. Nothing else in
the pipeline notices. `.env.production` is committed in every frontend for exactly this
reason — it holds no secrets, because Vite bakes every `VITE_*` value into a bundle
anyone can download.

The landing additionally runs `yarn verify` (42 assertions) and purges the Cloudflare
edge by URL — by URL rather than by zone, because purging the zone would also evict
every immutable hashed asset and make the next visitor refetch megabytes across a
border to be handed back byte-identical files.

---

## 5. Verify from outside the box

`curl` from your laptop, not from the server — half of what you are checking is
Cloudflare's behaviour.

```bash
HOST=new.vaghty.com

curl -sI https://$HOST | head -1                        # 200
curl -sI https://$HOST | grep -iE 'strict-transport|content-security|x-content-type'
curl -sI https://$HOST/no-such-page-xyz | head -1       # SPA: 200 · static: 404
curl -s  https://$HOST/robots.txt | head -3             # text, never HTML
curl -sI https://$HOST/sw.js | grep -i cache-control    # no-cache
curl -sI http://$HOST | head -1                         # 301 to https
```

The soft-404 check is the one people skip. `curl -sI https://$HOST/robots.txt` returning
`content-type: text/html` means the SPA fallback is answering for it and the extension
guard from §3.2 is missing.

---

## 6. Rollback

```bash
sudo rm /etc/nginx/sites-enabled/<host>.conf
sudo nginx -t && sudo systemctl reload nginx
```

The hostname stops being served; nothing else is affected. For a bad build, rsync the
previous `dist/` back — documents are served `no-cache`, so recovery is one navigation.

**There is no rollback for §0.** If the name has served plain HTTP to real visitors,
the only fix is a working certificate.

---

## 7. Runbook: the 2026-08-24 subdomain split

Specific to this change. Steps are ordered so each one is safe to stop at.

### 7.1 Prerequisites (start first — third-party lead time)

- [ ] **Register `online.vaghty.com` with Vandar** as the IPG callback domain. Vandar's
      `/api/v4/send` refuses to open a session at all if `callback_url` is on an
      unregistered domain, and it also allow-lists the calling IP. Until this is
      accepted, step 7.4 must not run.
- [ ] Confirm Kavenegar can send a plain (non-Lookup) SMS on the account's default
      line. The lead notification uses `Send`, not `VerifyLookup`, so it is subject to
      ordinary promotional-SMS rules that OTP is exempt from.
- [ ] `KAVENEGAR_API_KEY` is currently **blank** in the production `.env` while
      `SMS_PROVIDER=kavenegar`. Boot validation requires it — set it.

### 7.2 DNS + certificates (§1–§2)

`online.vaghty.com`, `biz.vaghty.com`, `storage.vaghty.com`. Nothing serves yet, so
nothing breaks.

`storage.vaghty.com` is needed because the production `.env` already sets
`MINIO_PUBLIC_BASE_URL=https://storage.vaghty.com/vaghty-public`, and **no vhost for
that name exists** — every provider photo URL the API returns currently points at a
hostname that does not resolve. Its vhost is a plain proxy to MinIO on loopback:

```nginx
server {
    server_name storage.vaghty.com;

    # Public objects only. The private bucket is never reachable here — its
    # reads are presigned GETs issued by the API after an authorisation check,
    # and those go to the same origin but carry a signature.
    location /vaghty-public/ {
        proxy_pass http://127.0.0.1:9000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # Keys are UUIDs and an object is never overwritten in place, so a
        # replaced photo is always a new URL.
        expires 30d;
        add_header Cache-Control "public, immutable" always;
    }

    # Anything else — the console, the admin API, bucket listings — is not
    # served on the public name. The console is loopback-only and reached
    # through an SSH tunnel; see docker-compose.prod.yml.
    location / { return 404; }

    listen 443 ssl; # managed by Certbot
    listen [::]:443 ssl; # managed by Certbot
}

server {
    listen 80;
    listen [::]:80;
    server_name storage.vaghty.com;
    return 301 https://storage.vaghty.com$request_uri;
}
```

### 7.3 Deploy the apps (§3–§4)

Both hosts go live. `vaghty.com` still serves the landing, old URLs still work.

```bash
cd /opt/vaghty/customers && git pull && yarn install --immutable && ./deploy/deploy.sh
cd /opt/vaghty/providers && git pull && yarn install --immutable && ./deploy/deploy.sh
```

### 7.4 Deploy the apex redirects BEFORE flipping the API

This ordering is the whole safety net. `inotex/landing/nginx.conf` 301s `/payment/*` to
`online.vaghty.com`, so a payer who was mid-checkout when the API's env changes comes
back to the old URL and is forwarded rather than 404'd.

```bash
cd /opt/vaghty/landing && git pull && yarn install --immutable
sudo cp nginx.conf /etc/nginx/sites-available/vaghty.com.conf
sudo cp deploy/snippets/*.conf /etc/nginx/snippets/
sudo nginx -t && sudo systemctl reload nginx
./deploy/deploy.sh
```

### 7.5 The API

The four `FRONTEND_*` values are already correct in the production `.env`. Two things
are not:

```dotenv
# ⚠️ Currently `CORS_ORIGIN=` (empty) in production, which is not "allow all" — it is
# the opposite. main.ts does `process.env.CORS_ORIGIN?.split(',') ?? false`, and an
# empty string splits to [''], an allow-list containing one origin that nothing can
# ever match. Every browser call from every frontend to this API is being refused
# right now. Set it before anything else in this step.
#
# The landing is on the list because it POSTs to /public/leads — it is a different
# origin from every app, and the only one that calls that endpoint.
CORS_ORIGIN=https://vaghty.com,https://online.vaghty.com,https://biz.vaghty.com,https://admin.vaghty.com

# Currently http://localhost:3000 — used to build the gateway callback and the .ics
# feed, both of which are opened by somebody other than this server.
PUBLIC_BASE_URL=https://api.vaghty.com
```

Then the lead-capture settings (leave `LEADS_ENABLED=false` until 7.7):

```dotenv
LEADS_ENABLED=false
LEADS_NOTIFY_PHONE=+989981078085
LEADS_MAX_PER_IP_PER_DAY=5
LEADS_MAX_PER_PHONE_PER_DAY=2
```

Swap to the production compose (§8), run the migration, restart:

```bash
cd /opt/vaghty/api && git pull
docker compose -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.prod.yml exec api yarn migration:run
curl -sf https://api.vaghty.com/api/v1/health/ready | jq
```

**Gate:** complete one payment round-trip in the Vandar sandbox — checkout, gateway,
return to `https://online.vaghty.com/payment/callback`, server-side verify, reservation
confirmed — before considering this step done.

### 7.6 Check the links that are sent by SMS

```bash
yarn test src/common/outbound-url-firewall.spec.ts   # asserts they read frontend.*
yarn minio:check                                     # CORS origins agree
```

Approve a test provider and confirm the SMS contains an `online.vaghty.com` link that
resolves. Paste a provider link into Telegram and confirm the unfurl shows their photo —
that exercises the crawler rewrite and `FRONTEND_APP_ORIGIN` together.

### 7.7 Switch on lead capture

```dotenv
LEADS_ENABLED=true
```

Restart, submit the investor form, confirm an SMS arrives at `09981078085` and a row
lands in `leads` with `sms_status='sent'`. If it misfires, set it back to `false` —
the endpoint 404s immediately, no redeploy.

---

## 8. Switching to `docker-compose.prod.yml`

The server is currently running `docker-compose.yml`, which is the **developer** file.
Against the production `.env` it does four things nobody intended — the full list is in
the header of `docker-compose.prod.yml`. The two that matter most:

- The api service's `environment:` block overrides `DATABASE_URL` and `REDIS_URL` from
  `.env`. `environment:` beats `env_file:`, so the generated Postgres password is
  discarded in favour of `vaghty:vaghty`, and Redis loses its password entirely.
- Every port is published on `0.0.0.0` — Postgres, Redis, MinIO's S3 API **and its
  admin console**, and Adminer.

**`ufw default deny incoming` does not protect you from that.** Docker inserts rules
into the `DOCKER` iptables chain, which is evaluated before ufw's, so a published port
is reachable from the internet with ufw enabled and denying. Check from off the box:

```bash
ss -lntp | grep -E '5432|6379|9000|9001|8081'        # on the server
nmap -Pn -p 5432,6379,9000,9001,8081 45.129.39.251   # from anywhere else
```

If those answer, treat the Postgres and Redis credentials as compromised and rotate
them along with everything else.

### The switch

`POSTGRES_PASSWORD` in `.env` is **not** the password the database was actually created
with — the dev compose hardcoded `vaghty`. The volume keeps the old password, so
changing the env var alone locks the API out. Change it inside Postgres first:

```bash
cd /opt/vaghty/api

# 1. Back up before touching credentials.
docker compose exec -T postgres pg_dump -U vaghty vaghty | gzip > ~/pre-switch-$(date +%F).sql.gz

# 2. Set the real password on the existing role, to the value already in .env.
docker compose exec -T postgres psql -U vaghty -d vaghty \
  -c "ALTER USER vaghty WITH PASSWORD '<POSTGRES_PASSWORD from .env>';"

# 3. Make sure .env's URLs use the compose SERVICE NAMES and carry the passwords:
#      DATABASE_URL=postgresql://vaghty:<password>@postgres:5432/vaghty
#      REDIS_URL=redis://:<password>@redis:6379

# 4. Bring the stack up on the production file.
docker compose -f docker-compose.prod.yml up -d --build

# 5. Confirm, then confirm the ports closed.
curl -sf http://127.0.0.1:3000/api/v1/health/ready | jq
ss -lntp | grep -E '5432|6379|9000|9001'    # every line must say 127.0.0.1
```

Redis needs no equivalent step: it has no persisted user database, so adding
`--requirepass` takes effect on restart. Existing BullMQ jobs survive in the AOF file.

Keep `docker-compose.yml` for local development. It is not wrong — it is just not this.
