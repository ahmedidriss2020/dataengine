# Putting DataEngine on the internet

From the SSH tunnel to a public URL, on the VPS that already runs the Hermes
Agent. Everything here is done on `srv1927440`; nothing in the application code
changes.

The target is `https://srv1927440.hstgr.cloud` — the VPS's own Hostinger
hostname, which already resolves to this box, so there is no DNS to arrange and
Let's Encrypt will issue for it immediately. A branded domain later is one line
of `.env` plus an A record; nothing else is bound to the name.

**The agent stays private.** Only the web app gets a public hostname. Hermes
keeps talking to it over the shared Docker network exactly as it does now, and
its dashboard and gateway remain unreachable from outside — see *Check what is
already public* below, because that may not currently be true.

---

## What actually changes

Until now this box has been defensible on a simple argument: nothing dials in.
The agent reaches out to Supabase, the web app was published on `127.0.0.1` and
read through an SSH tunnel, and every inbound port was closed. That argument
ends here. A machine holding `SUPABASE_SECRET_KEY` — a key that bypasses RLS on
every tenant's data — is about to accept requests from anyone.

That is a real trade and worth making deliberately, not as a side effect of a
deploy. Two consequences to decide on before you start:

- **Sign-up is open.** `/signup` calls `supabase.auth.signUp` directly. The
  moment the hostname resolves, anyone can create an account and an
  organization. RLS keeps them inside their own org, so this is not a data
  exposure — it is unbounded free storage and unbounded agent jobs charged to
  you. If that is not what you want, turn sign-ups off in the Supabase
  dashboard (**Authentication → Sign In / Providers → Allow new users to sign
  up**) and invite users instead. Do it before the URL exists, not after.
- **Two ports, one box.** Traefik terminating TLS on 443 is the only thing that
  should be listening to the internet here. The agent's own ports are not part
  of this deployment and must not become part of it by accident.

---

## 1. Check what is already public

Do this first, and do it **from your laptop, not from the VPS**. A firewall rule
you read on the box is not evidence about what the internet can reach:

```bash
for p in 80 443 4860 8642 8644; do
  printf '%s: ' "$p"
  curl -sS -o /dev/null -m 5 -w '%{http_code}\n' "http://srv1927440.hstgr.cloud:$p" || echo unreachable
done
```

Anything other than `unreachable` on **4860, 8642 or 8644** means the agent is
already answering the internet, and it needs to stop before you invite traffic
to this host.

`ufw` will not tell you this and cannot fix it on its own. Docker publishes
ports by writing its own iptables chain, which is consulted *before* ufw's
INPUT rules — so a container published on `0.0.0.0` is reachable even when
`ufw status` says the port is denied. That is a documented Docker behaviour, not
a misconfiguration of yours, and it is the single most common way a "firewalled"
box turns out not to be.

The fix is to stop publishing the port, not to add a rule. For the Hostinger-
managed agent application, edit its published ports in the Docker Manager panel
so they bind `127.0.0.1` rather than `0.0.0.0` — the web app reaches the gateway
over the shared Docker network and never needs a published port at all. Keep
your SSH tunnel for the dashboard:

```bash
ssh -L 4860:127.0.0.1:4860 root@srv1927440.hstgr.cloud
```

---

## 2. Preflight

Every value the compose file needs from this host is discoverable, and each one
fails quietly when wrong. Read them all at once:

```bash
ssh root@srv1927440.hstgr.cloud 'bash -s' < scripts/vps-preflight.sh
```

Read-only; starts nothing. Write down what it prints for `TRAEFIK_NETWORK`, the
Traefik entrypoint and certresolver names, `HERMES_NETWORK`, and which port
answered the `/webhooks/ask` probe with 401 or 403.

Two of those deserve a second look:

- **The entrypoint names.** Traefik conventionally calls them `web` and
  `websecure`, but that is a convention in a config file someone wrote, not a
  guarantee. A router with a name Traefik does not have is created successfully
  and never matches a request, so the app deploys cleanly and answers nothing.
- **`published: NONE`** on the Traefik container means Traefik is installed but
  not serving the internet on this box. In that one case, use the bundled Caddy
  fallback instead (`docker compose --profile caddy up -d`) and open 80/443
  yourself. Do not start a second proxy alongside a Traefik that *is* serving —
  they will fight over the ports, and Hostinger's other applications lose.

---

## 3. Configure

```bash
su - hermes
cd ~/dataengine/apps/web

cp .env.docker.example .env
nano .env
chmod 600 .env
```

The file documents every line. The ones that go wrong:

- **`HERMES_ASK_SECRET` / `HERMES_JOB_SECRET`.** Hermes stores the HMAC secret
  per route, not per gateway. One shared secret is right for at most one route,
  and the symptom of getting this wrong is not a failure to deploy — it is job
  dispatch that works perfectly beside questions that every one of them answer
  401. Read each route's own secret out of Hermes (`hermes webhook list`).
- **`HERMES_WEBHOOK_URL`.** A base URL with no path — the route appends
  `/webhooks/ask` itself. Prefer the service alias `http://hermes-agent:8644`
  over a container IP, which Docker reassigns on every recreate.
- **`WEB_DOMAIN`.** `srv1927440.hstgr.cloud`, matching the certificate you are
  about to be issued.
- **`WEB_HSTS_SECONDS`.** Leave it at `0` for the first deploy if you expect to
  tear this down. The header tells browsers never to speak plain http to this
  hostname again and cannot be withdrawn early — going up is free, coming back
  down means waiting it out.

---

## 4. Point Supabase at the public URL

This is the step that is easy to skip and produces the most confusing symptom.
Supabase builds every emailed link — confirmation, password reset, magic link —
from the project's **Site URL**, which is still pointing at localhost. Leave it
and your first real user gets a confirmation link to `http://127.0.0.1:3100`,
which works perfectly on your machine and nowhere else.

In the Supabase dashboard, **Authentication → URL Configuration**:

- **Site URL**: `https://srv1927440.hstgr.cloud`
- **Redirect URLs**: add `https://srv1927440.hstgr.cloud/**`

Keep the localhost entries in the redirect list — that list is an allow-list and
development still needs them. The Site URL is a single value, and it belongs to
production now.

While you are there, decide the sign-up question from the top of this document.

---

## 5. Build somewhere with cores

`next build` on this box pins its one core for minutes. Hostinger reads
sustained CPU as a possible compromise and throttles the whole VPS by 25% per
hour — which takes the agent down along with the deploy. Build where there is
CPU to spare and carry the image over:

```bash
# On a laptop or in CI:
docker build -t dataengine-web:latest \
  --build-arg NEXT_PUBLIC_SUPABASE_URL=... \
  --build-arg NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=... apps/web
docker save dataengine-web:latest | ssh root@srv1927440.hstgr.cloud docker load
```

Both build args are required and both are public by definition — Next inlines
them into the browser bundle, so passing them only as runtime environment yields
an image whose client code has `undefined` for the Supabase URL and fails at the
first query with nothing in the server log. `SUPABASE_SECRET_KEY` is deliberately
not a build arg; it is read at runtime and must never enter a layer.

Building in place is a defensible trade for one deploy, made knowingly: do it
once, off-hours, and expect the usage graph to spike.

---

## 6. Cut over

The demo stack and the production stack are the same compose project in the same
directory, so bring the old one down first. Skipping this leaves a container
holding the `127.0.0.1:3100` publish and the service name:

```bash
cd ~/dataengine/apps/web
docker compose -f docker-compose.demo.yml down

docker compose up -d          # no --build: uses the image you loaded
docker compose logs -f web
```

Watch for `Ready in`. Traefik picks the labels up on its own within a second or
two of the container becoming healthy; there is nothing to reload.

---

## 7. Verify, in this order

From your laptop:

```bash
# The redirect exists. Expect 301, and a Location on https.
curl -sSI http://srv1927440.hstgr.cloud | head -3

# The certificate is real and issued for this name.
curl -sSI https://srv1927440.hstgr.cloud | head -3
echo | openssl s_client -connect srv1927440.hstgr.cloud:443 \
  -servername srv1927440.hstgr.cloud 2>/dev/null |
  openssl x509 -noout -subject -issuer -dates
```

Then in a browser: sign in, open a workspace, upload a fixture, and ask the
agent a question. That last step is the only one that exercises the path this
deployment did not change — the answer does not come back over HTTP at all. The
gateway accepts in milliseconds, the agent writes into `hermes_answers`, and the
browser picks it up over Realtime. A question that is accepted and never
answered is a fault on the agent's side of Supabase, not in the app you just
published.

Finally, re-run the port scan from step 1. It should now answer on 80 and 443
and be unreachable on everything else.

---

## When it does not work

| Symptom | Cause | Where to look |
|---|---|---|
| Traefik's own 404 page | Router never matched: wrong entrypoint name, wrong `WEB_DOMAIN`, or the container is not on Traefik's network | `docker inspect $(docker compose ps -q web) -f '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}'` — Traefik's network must be listed |
| Connection refused on 443 | Traefik is not serving the internet on this box | `docker port traefik-traefik-1` — empty means use the Caddy fallback |
| Certificate warning, or plain http only | ACME challenge failed | Traefik's logs; the name must resolve to this box *before* first start, and failures back off for hours |
| Sign-in returns to the login page, no error | Auth cookies are `Secure` and were discarded — you are on http, not https | Confirm the redirect from step 7 actually fires |
| Emailed links point at localhost | Supabase Site URL never moved | Step 4 |
| Every question 401s, jobs still work | Per-route HMAC secret | `HERMES_ASK_SECRET` in `.env` |
| Every question 502s | Gateway address changed under you — Docker reassigns container IPs on recreate | Use `http://hermes-agent:8644`, not an IP |
| App fine, explanations suddenly plainer | The worker lost the agent's network; nothing errors | [RUNBOOK](./RUNBOOK.md), first section |

## Rolling back

One command, and the public hostname stops answering:

```bash
cd ~/dataengine/apps/web
docker compose down
docker compose -f docker-compose.demo.yml up -d
```

You are back on the SSH tunnel. Note what this does *not* undo: the HSTS header
already sent to anyone who visited, and the Supabase Site URL, which you should
move back if development depends on it.
