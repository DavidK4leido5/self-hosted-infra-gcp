# Shortener

A URL shortener built as a self-hosted infrastructure showcase. On GCP, a
managed regional external passthrough Network Load Balancer owns the anycast
public IP. Behind it, a self-hosted Envoy ingress pool terminates TLS and routes
to gateway VMs. Each gateway VM has a local Envoy sidecar that load-balances
auth and links directly over the VPC, so internal calls never re-enter the
ingress layer. A custom controller autoscales the configured worker pools
on host CPU at 60%, replaces unhealthy VMs, and pushes separate endpoint views
over xDS. There is no GCP Application Load Balancer and no Kubernetes.

> **Current showcase topology (gateway + links only).** The live GCP stack is
> reduced to gateway and links; auth is deliberately not deployed. `up.sh`
> deploys 5 VMs: the manager, two ingress Envoys (kept for HA and capacity),
> one gateway, and one links worker. Auth source code and binaries remain, but
> the auth pool is not listed in `infra/gcp/pools.json`. Restoring auth means
> adding the auth pool entry back to `infra/gcp/pools.json`. The descriptions
> below cover the full three-pool architecture unless marked otherwise.

## GCP architecture

Terraform creates the VPC, one managed anycast frontend, two fixed ingress
Envoy VMs, a manager VM, and the IAM and network plumbing. The controller on the
manager creates and deletes the gateway, auth, and links worker VMs.

    client
      | HTTPS 443 / HTTP 80 redirect
      v
    GCP external passthrough NLB (managed L4 anycast frontend, one regional IP)
      | TCP 80/443, health-checked backends
      v
    ingress Envoy pool: 2 fixed e2-medium VMs across zones
      | TLS termination, public routing only to the gateway pool
      v
    gateway pool (controller-managed e2-standard-2 VMs, 1-4)
      | local Envoy sidecar on each gateway VM, 127.0.0.1:10000
      |-- /api/auth/, /internal/sessions/validate -> auth pool :8081
      |-- /api/links, GET /{code}                 -> links pool :8082

    shortener-manager (e2-medium)
      |-- controller: GCE VM lifecycle, health, CPU autoscaler
      |-- xDS/ADS server :18000
      |    shortener-ingress view -> gateway endpoints only
      |    shortener-gateway-sidecar view -> auth and links endpoints only
      |-- HTTP bootstrap/artifacts/SD :8080
      |-- Prometheus, Grafana, Alertmanager, alert-sink

    workers (private) -- Cloud NAT --> Neon PostgreSQL (external)

  - **gateway, auth, links pools**: each service has its own pool (the current
    reduced topology configures gateway and links only; auth code remains).
    Every worker VM runs one service binary under systemd, has no public IP, is
    labelled
  `shortener-managed=true` and `shortener-pool=<pool>`, and is tagged
  `shortener-worker` plus `shortener-<pool>`. Workers default to
  `e2-standard-2` with a 20GB standard disk.
- **Gateway local sidecar**: gateway workers are the only worker pool that
  installs Docker. Their bootstrap also runs an Envoy sidecar as a container on
  the VM network namespace, listening on `127.0.0.1:10000` with admin on
  `127.0.0.1:9902`. It routes gateway calls to auth and links directly and gets
  only those two endpoint sets from the `shortener-gateway-sidecar` xDS view.
  The gateway's `AUTH_URL` and `LINKS_URL` point at the localhost listener, and
  its `/readyz` fails unless the sidecar admin `/ready` check succeeds. It is
  not an extra VM and not a shared internal load balancer.
- **Ingress Envoy pool**: two fixed `e2-medium` VMs in `asia-southeast1-b`
  and `asia-southeast1-c`, private only, running Envoy from Docker with host
  networking. Envoy terminates TLS with a Let's Encrypt certificate for
  `<anycast-ip>.sslip.io`, redirects HTTP to HTTPS, returns 404 for `/metrics`,
  and sends public application traffic only to the gateway pool. The one
  exception is the exact path `/dashboard/snapshot`, a read-only live metrics
  snapshot routed to the manager for the operations dashboard. Admin is on
  port 9901, reachable only from the manager. The ingress pool is fixed
  Terraform infrastructure; the controller does not autoscale it.
- **Anycast frontend**: a GCP regional external passthrough Network Load
  Balancer with one regional external IP, two TCP forwarding rules (80 and 443),
  and a TCP:80 health check on the ingress VMs. It is a layer 4, non-proxying
  frontend: traffic keeps the client source IP and the forwarding-rule
  destination IP, so Envoy binds all interfaces. It has no VM and is the only
  managed GCP data-plane service in the design. It is regional anycast with
  failover across the two ingress VMs in one region, not global anycast; a
  global design would use the global external Application Load Balancer.
- **Certificates**: `up.sh` obtains one Let's Encrypt certificate for the
  anycast IP's `sslip.io` name on ingress-1 with certbot standalone. During
  that step ingress-1 is the only healthy port-80 backend, so the NLB routes the
  HTTP-01 challenge to it. The certificate is copied to ingress-2, then both
  Envoy containers start. Renewal is manual; see the infra README.
- **Manager VM** (`shortener-manager`): runs the controller as a systemd
  service and Prometheus, Grafana, Alertmanager, and alert-sink in Docker
  Compose. Its service account has `compute.instanceAdmin.v1`,
  `iam.serviceAccountUser`, and `compute.viewer`. The controller uses the
  manager's metadata token; no service-account JSON keys are stored.
- **Firewalls**: ingress VMs accept public TCP 80/443 only through the NLB (the
  VMs have no external IPs); manager xDS 18000 accepts ingress Envoy and gateway
  sidecars; manager 8080 accepts workers for bootstrap and artifacts plus the
  ingress pool for the read-only `/dashboard/snapshot` path; workers 8080-8082
  accept only the ingress pool, gateway, or manager as appropriate.
  Ingress Envoy admin 9901 is reachable only from the manager.
  SSH to the manager is allowed from the current admin IP; ingress VMs accept
  SSH only from the manager and are reached through a ProxyJump. Worker ports
  8080-8082 are never public.
- **Neon PostgreSQL** stays external and persists across deployments.

Pool sizes, ports, machine types, and policy live in
[`infra/gcp/pools.json`](infra/gcp/pools.json). The current file lists gateway
1-4 and links 1-4 `e2-standard-2` workers at a 60% CPU target. The live reduced
topology is five VMs: one manager, two ingress Envoys, one gateway worker, and
one links worker. With auth restored, the full topology has gateway 1-4, auth
1-3, and links 1-4: six VMs at minimum and three fixed VMs plus eleven workers
at maximum worker scale.

See [infra/gcp/README.md](infra/gcp/README.md) for the detailed topology, IAM,
firewalls, certificate runbook, and lifecycle. Test history is in
[docs/testing/TEST-LOG.md](docs/testing/TEST-LOG.md).

## Autoscaling and self-healing

Each service exposes whole-VM CPU utilization as
`shortener_host_cpu_utilization_percent{service="<pool>"}` from `/proc/stat`.
Prometheus discovers workers through the controller's
`/prometheus/targets?pool=<pool>` HTTP service discovery endpoint and scrapes
each VM's `/metrics`. The controller queries the pool average from Prometheus
every 10s:

- Scale up when average CPU is at or above **60%** for 3 consecutive samples,
  subject to the 30s cooldown and the pool maximum. The controller waits until
  every worker in the current desired capacity is ready before counting another
  scale-up, so a slow-booting VM does not cause a burst of extra workers.
- Scale down when average CPU is at or below **30%** for 6 consecutive samples,
  subject to the cooldown and the pool minimum.
- Scale-in removes the worker from xDS first, waits `drain_seconds` (10s), then
  deletes the VM. The controller keeps track of the desired count and creates
  replacements for missing workers.

Gateway sidecar CPU is part of the gateway VM's host CPU, so it counts toward
the gateway pool's own scaling signal. The ingress pool is not part of this
autoscaler and stays at two VMs. Scaling one worker pool never directly changes
  another pool's desired count; each deployed pool uses its own CPU samples
and limits.

Self-healing is independent of CPU. Every 2s the controller probes each
worker's `/readyz` and lists the labelled GCE instances. A failed probe removes
the endpoint from Envoy immediately. A worker that is unavailable beyond the
boot grace (480s) plus unhealthy grace (30s) is replaced. Envoy also runs its
own `/readyz` health checks (1s timeout, 2s interval, 2 failures to remove, 2
successes to restore). Gateway readiness includes its local sidecar, so a
gateway with a dead sidecar is removed and eventually replaced. Scale-down and
self-healing actions appear in the controller journal.

The ingress Envoy pool is health-checked by the NLB health check and by its own
gateway health checks. If one ingress VM fails, the NLB removes it and new
connections go to the other ingress VM. Existing connections to the failed VM
can break; this is not connection-state replication.

## GCP lifecycle

GCP is kept torn down when not in use so credits are not burned by idle VMs.
Run these from Git Bash:

    bash infra/gcp/up.sh    # cold start: NLB, ingress pair, manager, build, cert, workers
    # use the https://<anycast-ip>.sslip.io URL printed by the script
    bash infra/gcp/down.sh

`up.sh` applies Terraform (manager, two ingress VMs, NLB, VPC, NAT, IAM),
uploads the committed repository at `HEAD`, builds the service and controller
binaries on the manager, starts the observability stack and controller, obtains
the certificate while the NLB is already routing port 80 to ingress-1, copies it
to ingress-2, and starts both ingress Envoys. The controller creates the initial
workers for the pools listed in `infra/gcp/pools.json` (gateway and links in the
current reduced topology; no auth VM is created). The script waits for all
deployed pools and public HTTPS health before printing the URL. It still prints
an admin-login URL because local credentials persist, but login returns 503
while auth is not deployed. The anycast frontend has two forwarding rules, so
the fixed cost is a little higher than the single-rule estimate; the stack is
still intended for short test windows, not 24/7.

`down.sh` stops the controller, deletes controller-created worker VMs (by label
and name pattern), then runs `terraform destroy` for the NLB, ingress VMs,
manager VM, anycast address, network, NAT, firewalls, and service accounts. The
managed Neon database, local credentials, SSH key, and Terraform state persist.
The anycast IP is released on down, so the URL and certificate change on the
next up.

Scripts use the DSN in `~/.config/shortener-gcp/db-url.txt` and the admin
password in `~/.config/shortener-gcp/admin.txt`. `up.sh` deploys git `HEAD`;
commit changes before deploying. See the infra README for prerequisites, the
SSH ProxyJump setup, and the SSH tunnel command for Grafana, Prometheus,
Alertmanager, and ingress Envoy admin.

## Services

- `gateway`: public entry point, routing, and authentication enforcement. It
  calls auth and links through its local Envoy sidecar at `127.0.0.1:10000`.
- `auth`: users, login, sessions, and internal session validation. Source and
  binaries remain, but the auth pool is not deployed in the current reduced
  topology.
- `links`: creates and redirects short links.
- `controller`: GCE VM provider, pool reconciliation, CPU autoscaling,
  self-healing, multi-view xDS/ADS endpoint publishing, worker bootstrap and
  artifact server, Prometheus HTTP service discovery, and `/status`.
- **Ingress Envoy pool**: two fixed VMs behind the GCP NLB. Public TLS
  termination, HTTP redirect, and dynamic EDS load balancing to the gateway
  pool only.
- **Gateway Envoy sidecars**: one per gateway VM. Local load balancing to links
  (and auth when the auth pool is deployed) only, over private worker ports.

## Deferred improvements

The current test cycle deliberately keeps the architecture as built. Known
limits and deferred improvements:

- **Ingress pool autoscaling.** The ingress pool is fixed at two `e2-medium`
  VMs; it is not part of the worker autoscaler. A later step can add a
  controller-managed ingress pool or a managed instance group behind the NLB.
- **Manager HA and rolling updates.** One manager VM runs the control plane and
  observability, and worker updates are create-and-delete rather than rolling.
- **Certificate renewal.** Let's Encrypt issuance is automated during `up.sh`
  but renewal is manual. A production step would use DNS-01 or a managed
  certificate. The anycast IP and certificate also change after every
  `down.sh`/`up.sh`.
- **Regional anycast.** The NLB is regional, has no WAF/Cloud Armor attachment,
  and does not do global failover. A global design would use a global external
  Application Load Balancer.
- **HTTP versus gRPC comparison.** Service calls remain HTTP/1.1 JSON. The
  planned latency comparison with gRPC is still a future test.
- **Worker minimum.** Pools at `min=1` have a one-VM outage gap during
  self-heal; raising `min` would trade cost for availability.
- **GCP quota and the two-worker cap.** The binding project limit is global
  `CPUS_ALL_REGIONS` 12, with 8 instances; regional `CPUS` 32 is not the limit.
  The reduced baseline uses 7 CPU quota units and 5 instances across 5 VMs.
  Both pools now have `max: 2`: gateway 2 + links 2 adds 4 CPU units and 2
  instances, for 11 CPU units and 7 instances. That is the designed ceiling.
  A third worker would need 13 CPU units and is not allowed by the quota.
  Full three-pool quota arithmetic is historical: the baseline used 9 CPU
  units and 6 instances; one extra worker per pool needed 15 / 9 and the old
  maxima (gateway 4, auth 3, links 4) needed 25 / 14. Cloud Quotas preferences
  for 32 CPUs / 16 instances, 15 / 9, 25 / 14, and 13 CPUs were not granted.
- **Links DB connection pool and per-pool CPU target.** Links workers now get
  `pool_max_conns=16` in `DATABASE_URL` from the controller bootstrap, so
  redirect throughput is no longer capped by pgx's default of four connections.
  Gateway keeps the global 60% CPU target; links overrides it to 20% because a
  DB-bound links worker sits well below 60% CPU until it is already queueing.
  The per-pool target is read from `pools.json`.
- **Capped default test.** The default is now a two-stage public load: 1,500
  redirects/s for 150s, then 2,600 redirects/s for 120s. Gateway scales 1 -> 2
  and links scales 1 -> 2; both pools stay at their max of 2. At 2,600 rps
  gateway holds about 60-62% CPU without a third worker, and the k6 thresholds
  pass. GCP Monitoring shows ingress at about 70-80% CPU at that point, so
  ingress is already a co-bottleneck. T-049 is the evidence. T-048 is historical: it ran the old 1,500
  redirects/s + 2 logins/s default on the full three-pool topology and did not
  exercise links scaling.
- **Dashboard event fidelity and history.** The collector derives events from
  status samples, so quota-failed transient inserts can look like self-heal rows;
  its history window is five minutes. Annotate failed creates and keep a longer
  or exportable history before using the graph for a multi-phase campaign.

A production step would use a controller-managed ingress pool or managed
instance group, automatic certificate renewal, and a leader-elected controller.

## Local development stack

The Docker Compose stack is a local development harness for the application and
observability, not the production topology. It runs the services on one host
with a static local Envoy configuration, Docker DNS, and the local Postgres
container. It does not run the GCP controller or VM autoscaler.

Requirements: Docker Desktop, Git Bash, and Go 1.27 or newer for the admin
command and tests.

    cp .env.example .env
    docker compose up -d --build

Apply each migration once per database:

    docker compose exec -T db psql -v ON_ERROR_STOP=1 -U shortener -d shortener < migrations/0001_create_links.sql
    docker compose exec -T db psql -v ON_ERROR_STOP=1 -U shortener -d shortener < migrations/0002_create_auth.sql

Create the local admin user once:

    set -a
    source .env
    set +a
    ADMIN_EMAIL=admin@example.com ADMIN_PASSWORD=local-admin-password go run ./cmd/adduser

Open http://127.0.0.1:8080 or use curl through the local Envoy listener.

Gateway routes:

- `GET /healthz` (liveness)
- `GET /readyz` (readiness; Envoy health checks use this)
- `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`
- `POST /api/links` (requires a valid session cookie)
- `GET /{code}` (public redirect)

Envoy admin is at http://127.0.0.1:9901. Scale local containers with Compose as
needed:

    docker compose up -d --scale gateway=2 --scale links=2

Stop the stack without deleting data:

    docker compose down

`docker compose down -v` also deletes the local database volume.

## Observability

Both the manager stack and the local Compose stack run Prometheus, Alertmanager,
Grafana, and a local webhook sink for alert notifications.

- Prometheus: http://127.0.0.1:9090 (on GCP, through the SSH tunnel)
- Grafana: http://127.0.0.1:3000 (login: `admin` / `local-grafana-password`)
  with the provisioned "Shortener overview" dashboard
- Alertmanager: http://127.0.0.1:9093
- Envoy admin: http://127.0.0.1:9901 (on GCP, forwarded to an ingress VM private IP through the manager SSH tunnel)
- Alert webhook sink: `docker compose -f compose.manager.yaml logs -f alert-sink`
  on the manager, or `docker compose logs -f alert-sink` locally

Each service exposes Prometheus metrics on `/metrics`. The public ingress returns
404 for `/metrics`; Prometheus scrapes workers directly over the private network
on GCP or through Docker DNS locally. On GCP the dashboard also shows host CPU by
pool against the 60% scale-up target. The provisioned dashboard file is
`observability/grafana/dashboards/shortener.json`.

Alert rules live in `observability/prometheus/alerts.yml` and include
`TargetDown` for worker pools and Envoy, `GatewayHighErrorRate`,
`HighRequestLatency`, and `PoolCPUHigh`. The local thresholds are short so
alert drills finish quickly. Alertmanager sends firing and resolved
notifications to the local webhook sink.

On GCP, Prometheus targets are dynamic: the controller's HTTP service discovery
returns the current VMs for each pool, and Prometheus refreshes every 5 seconds.
The Envoy stats job scrapes both ingress Envoy admin listeners (manager-only on GCP).
Each gateway also exports client-side upstream HTTP metrics for its auth and links
calls: `shortener_upstream_http_requests_total{upstream,status}` and
`shortener_upstream_http_request_duration_seconds{upstream}`. These are the
source for the dashboard's inter-service HTTP graph; `service="gateway"` is a
constant label on them.

The live operations dashboard reads a read-only, CORS-enabled snapshot at
`GET https://<anycast-ip>.sslip.io/dashboard/snapshot`. The ingress Envoy routes
only that exact path to the manager's controller (port 8080); normal application
traffic still routes only to the gateway pool. The snapshot joins controller
state with Prometheus history (CPU, pool worker counts, request rate, p95 latency,
error rate) and adds one `httpEdges` sample per history point for three hops:
`ingress-gateway` (gateway server HTTP metrics), `gateway-auth`, and
`gateway-links` (the gateway's upstream HTTP metrics). The dashboard omits the
auth cards and `gateway-auth` edge when the snapshot has no auth pool. The API
is read-only and contains no credentials or database DSNs.

Reload Prometheus after editing rules:

    curl -X POST http://127.0.0.1:9090/-/reload

Reload Envoy after editing the local config:

    docker compose restart envoy

## Load tests

### One-command launcher

From Git Bash, `loadtest/run.sh` wraps the k6 tests and the GCP lookups they
need:

    bash loadtest/run.sh              # default gateway+links showcase
    bash loadtest/run.sh default      # 1,500 then 2,600 redirects/s, about 5m35s
    bash loadtest/run.sh gateway      # gateway-only autoscale test, 1,500 redirects/s
    bash loadtest/run.sh capacity     # capped staircase, run `reset` first, about 8m55s
    bash loadtest/run.sh smoke        # short redirect smoke test, 30 rps for 20s
    bash loadtest/run.sh auth         # auth-only login test (needs the full auth pool)
    bash loadtest/run.sh selfheal     # links self-heal test (default pool)
    bash loadtest/run.sh selfheal gateway
    bash loadtest/run.sh reset        # clear dashboard history/events, no VM changes
    bash loadtest/run.sh help

Default (no argument) is the capped gateway+links showcase for the reduced topology:
`loadtest/autoscale.js` at 1,500 redirects/s for 150s, then 2,600 redirects/s
for 120s, with `LOGIN_TO=0`, a 20s ramp, a 30s stage ramp, and a 15s ramp down
(about 5m35s). It uses `PRE_VUS_REDIRECTS=400` and `MAX_VUS_REDIRECTS=2000`.
Both pool maxima are 2. It needs a working link and drives ingress -> gateway -> links.

`gateway` is the explicit gateway-only autoscale test: 1,500 redirects/s, no
logins, 20s ramp, 140s hold, 15s ramp down.

`reset` waits for the reduced baseline (two healthy workers in the snapshot and
two `shortener-managed` instances in gcloud, including any draining/STOPPING
worker; override with `EXPECTED_WORKERS=3` for the full topology), then calls the
loopback-only `POST /dashboard/reset` endpoint through SSH on the manager. It
clears the dashboard's five-minute history, events, and logs without restarting
the controller or dropping xDS streams. It changes no VMs. `auth` remains
available but requires restoring the auth pool and the full topology.

See [docs/testing/runs/T-049-default-capped-pools-report.md](docs/testing/runs/T-049-default-capped-pools-report.md)
for the capped default run. T-048 is historical: it ran the old 1,500
redirects/s + 2 logins/s default on the full three-pool topology. See
[docs/testing/runs/T-048-default-showcase-report.md](docs/testing/runs/T-048-default-showcase-report.md).

`showcase/01-gateway.sh`, `showcase/02-selfheal.sh`, and
`showcase/03-default.sh` each run `reset` and then the matching mode. See
[showcase/README.md](showcase/README.md) for the three-scene runbook.

`capacity` is the diagnostic staircase used to find the ceiling. After a
`reset`, it warms up at 1,500 rps for 260s (enough for both workers to boot),
then steps through 3,000, 3,300, 3,600, and 4,000 redirects/s for 45s each
with 15s ramps. Thresholds are disabled so saturation is visible as data; the
run takes about 8m55s. T-050 result: 2,600 rps is clean; at the 3,600 target
the system delivered 3,611 rps with 7.06% errors and 2.04s p95, and the 4,000
target delivered less useful work while errors remained. Both ingress VMs and
gateway hit their CPU ceiling at the top end (ingress near 100%, gateway
82-94%, links near 32%), so ingress and gateway are co-bottlenecks. See
[docs/testing/runs/T-050-capacity-staircase-report.md](docs/testing/runs/T-050-capacity-staircase-report.md).

The wrapper exists because k6 cannot call gcloud or read local credential
files. It discovers the URL itself: it reads the anycast IP from the
`shortener-nlb-https` forwarding rule in `asia-southeast1` and builds
`https://<ip>.sslip.io`. It uses the default code `yavwojpk` and, if that does
not return 302, creates a link through the admin API. It reads
`~/.config/shortener-gcp/admin.txt` (line 1 email, line 2 password) only for
link creation and `auth` mode; the default redirect-only run sends no login
traffic and never prints credentials. k6 is expected at
`/c/Program Files/k6/k6.exe`, then on `PATH`.
Override any of this with `BASE_URL`, `CODE`, `EMAIL`, `PASSWORD`, `K6_BIN`,
`ADMIN_FILE`, `ANYCAST_IP`, `REGION`, `DEFAULT_CODE`, `SSH_KEY`,
`SELFHEAL_RATE`, `SELFHEAL_DURATION`, `SELFHEAL_DELAY`, or `SELFHEAL_TIMEOUT`.

`selfheal` is an outage test, not a zero-downtime test. It runs
`loadtest/redirect.js` at 50 redirects/s constant, 110s for links and 240s for
gateway with `--no-thresholds`, waits 8s, then deletes the single RUNNING worker
while probing the redirect URL every 2s. It passes when it sees a non-302
response and then a 302 again, a new worker name, and a new self-heal event in
the public snapshot. It refuses to start unless the target pool has exactly
one RUNNING worker. Because the pool minimum is 1, deleting that worker causes
a real outage and a high failure rate until the controller replaces it. The
optional second argument is `links` (default) or `gateway`; `showcase/02-selfheal.sh
gateway` selects the gateway variant. The 2026-12-24 links run is documented in
[docs/testing/runs/T-047-selfheal-report.md](docs/testing/runs/T-047-selfheal-report.md)
(recorded on the full three-pool topology; the links path is unchanged). The
gateway run is in
[docs/testing/runs/T-051-selfheal-gateway-report.md](docs/testing/runs/T-051-selfheal-gateway-report.md):
first 503 at 6s, 302 again at 207s (201s outage), replacement
`shortener-gateway-d8388c`, self-heal event duration 168s. Gateway now defaults
to a 240s k6 run and a 360s probe timeout because replacing it is slower than
replacing links.

### Raw k6 scripts (advanced)

`loadtest/redirect.js` drives public redirects through Envoy with k6. Pass a
valid link code, and set `TARGET_URL` if the link does not target
`https://example.com/`:

    k6 run -e BASE_URL=https://<anycast-ip>.sslip.io -e CODE=<code> -e MODE=constant -e RATE=10 -e DURATION=20s loadtest/redirect.js
    k6 run -e BASE_URL=https://<anycast-ip>.sslip.io -e CODE=<code> -e MODE=ramp -e RAMP_TO=120 -e RAMP_UP=30s -e HOLD=45s -e RAMP_DOWN=20s loadtest/redirect.js

`loadtest/autoscale.js` is the mixed public-path test used for the dashboard
scale-up report: redirects go ingress -> gateway -> links, and valid logins go
ingress -> gateway -> auth (Argon2id). Set `REDIRECT_TO=0` or `LOGIN_TO=0` to
disable one scenario. `loadtest/run.sh default` calls it with
`REDIRECT_TO=1500` and `LOGIN_TO=0`; `gateway` also uses `LOGIN_TO=0` with a
longer hold. Run directly, the script defaults to 600 redirects/s plus 20
logins/s, so pass the env explicitly. The scripts use arrival-rate scenarios and
can be sized with `RAMP_UP`, `HOLD`, `RAMP_DOWN`, `PEAK_*`, `PRE_VUS_*`, and `MAX_VUS_*`:

    k6 run -e BASE_URL=https://<anycast-ip>.sslip.io -e CODE=<code> -e REDIRECT_TO=1500 -e LOGIN_TO=0 -e RAMP_UP=20s -e HOLD=140s -e RAMP_DOWN=15s loadtest/autoscale.js
    k6 run -e BASE_URL=https://<anycast-ip>.sslip.io -e CODE=<code> -e EMAIL=<admin-email> -e PASSWORD=<admin-password> -e REDIRECT_TO=0 -e LOGIN_TO=8 -e RAMP_UP=10s -e HOLD=110s -e RAMP_DOWN=10s loadtest/autoscale.js

The second command needs the full three-pool topology (auth restored) and fails
against the reduced stack. The 2026-12-24 full-topology run is documented in
[docs/testing/runs/T-046-autoscale-report.md](docs/testing/runs/T-046-autoscale-report.md).
Gateway, auth, and links each scaled 1 -> 2 and back. Two constraints shaped the
run: the project quota allows only one extra e2-standard-2 at a time, so the
phases were sequential, and links needed a temporary `pool_max_conns=16` to get
above 60% CPU under redirect load. The temporary setting and temporary loadgen
VM were removed; the stack was left up at the six-VM baseline.

For the local stack, use `-e BASE_URL=http://127.0.0.1:8080`. The ramp scenario
starts at 5 requests/second, climbs to 120 requests/second, holds, and ramps
back to 5. During the ramp, watch the controller add gateway and links workers
when pool CPU reaches 60%, and remove them after CPU falls below 30%. Create a
link that 302s to `https://example.com/` before running the load test, and
warm the redirect path first.

## Fleet dashboard

`dashboard/` is the control room for the architecture and autoscaling story.
The deployed build is at https://davidk4leido5.github.io/self-hosted-infra-gcp/.
It has two sources:

- **Mock data** is the default when no API URL is configured. It replays a
  scripted three-minute anycast pool story with scale-up, scale-down, and
  self-heal events, including the inter-service HTTP graph.
- **Live snapshot API** is used when `VITE_API_URL` / the repository Actions
  variable `API_URL` is set and `DATA_SOURCE=api` (or `VITE_DATA_SOURCE=api`).
  The page polls `GET <API_URL>` every two seconds. A static build can also be
  pointed at a snapshot with `?api=https://<anycast-ip>.sslip.io/dashboard/snapshot`,
  which is useful when the anycast IP changed after a redeploy. When `gh` is
  installed and authenticated, `up.sh` sets `API_URL` to the new anycast host and
  triggers the Pages rebuild automatically; set `SKIP_DASHBOARD_UPDATE=1` to skip it.

The live page shows the pools present in the snapshot. With auth deployed it
shows gateway, auth, and links; in the current reduced gateway+links topology
the auth lane, cards, legends, charts, and `gateway -> auth` edge are omitted,
and the status reads 2 of 4 workers. It shows host CPU against the gateway 60% and links 20% targets,
worker counts, self-heal and scaling events, live logs, and graphs for
inter-service HTTP request rate and p95 latency across `ingress -> gateway`,
`gateway -> links`, and (when present) `gateway -> auth`, with current error
rates. The snapshot is read-only and unauthenticated. The fleet snapshot
describes the worker fleet; the managed NLB, fixed ingress pair, and manager
are fixed UI topology. The GitHub Pages workflow builds the site from
`dashboard/` and is triggered by `dashboard/**` changes or `workflow_dispatch`;
the run for commit 36c2880 succeeded (run 51520355462).

    cd dashboard
    npm install
    npm run dev

See [dashboard/README.md](dashboard/README.md) for the current mock story,
snapshot contract, state previews, keyboard controls, and Pages setup.

## Graceful shutdown

The service processes already implement graceful shutdown: on SIGTERM or SIGINT,
gateway, auth, and links switch `/readyz` to 503, wait 7 seconds for Envoy
health checks to remove them, then stop the HTTP server. On GCP, systemd allows
30 seconds before killing a service, and the controller removes a scale-in
worker from xDS and waits 10 seconds before deleting the VM. The ingress Envoy
pool and gateway sidecars send no new requests to a removed endpoint, and GET
retries prefer another healthy host. POST requests are never retried.

## Failure behavior

- Gateway validates the session on every protected request and fails closed with
  503 when auth is unavailable. Public redirects do not require auth.
- Ingress Envoy and gateway sidecars health-check their upstream clusters
  (`/readyz`) every 2s. A host is removed after two failures and re-added after
  two successes. Their EDS clusters set `ignore_health_on_host_removal: true` so
  an endpoint the controller removes from xDS is dropped immediately instead of
  waiting to fail health checks. Gateway `/readyz` also checks the local sidecar
  admin `/ready`; a dead sidecar makes the controller replace the gateway.
- Envoy retries GET requests on 5xx, reset, and connection failure, at most
  twice, preferring a different host than the one that just failed. POST
  requests such as login and link creation are never retried.
- Envoy's connect timeout is 0.25s, so a dead worker fails over quickly. The
  gateway keeps a 2s auth client timeout and a 5s upstream response-header
  timeout; link creation limits URL length to 2048 bytes and accepts only http
  or https targets.
- The controller treats a failed `/readyz` probe as an immediate endpoint
  removal, then waits for the boot and unhealthy grace periods before replacing
  the VM. A crashed service is normally restarted first by systemd.
- The worker metrics endpoint is reachable only over the private network and
  scraped by the manager's Prometheus. The public ingress returns 404 for `/metrics`.

## Host development

The services can still run directly with Go in separate terminals. Load `.env`
first, then run `go run ./cmd/auth`, `go run ./cmd/links`, and
`go run ./cmd/gateway`. The gateway then uses
`AUTH_URL=http://127.0.0.1:8081` and `LINKS_URL=http://127.0.0.1:8082`.

Run the test suite from the repository root:

    go test ./...
