# Three-scene live showcase

Three wrappers run the GCP stack live from Git Bash. Each scene calls
`bash loadtest/run.sh reset` first, so the dashboard's five-minute history and
events belong to that scene, then runs one `loadtest/run.sh` mode. Total
duration depends on the reset wait; the k6 part is listed for each scene.

The live stack uses the reduced showcase topology: gateway and links only, with
auth intentionally not deployed. It is 5 VMs: manager, two ingress Envoys, one
gateway worker, and one links worker.

## Prerequisites

- Stack up at the baseline: manager, two ingress VMs, and one healthy worker
  each for gateway and links (gateway and links desired=1). Auth code and
  binaries remain, but there is no auth pool or auth VM.
- `gcloud` authenticated against the project, k6 installed (or `K6_BIN` set),
  the admin credential file (read only when a link must be created; the default
  run sends no logins), and the SSH key used by `loadtest/run.sh`.
- Live dashboard: https://davidk4leido5.github.io/self-hosted-infra-gcp/
  (Live, API source), over its 5-minute window.
- Optional preflight: `bash loadtest/run.sh smoke` (30 redirects/s for 20s).
  It does not reset anything. Do not run it during a scene.
- Run scenes one at a time. `reset` waits for the baseline (two healthy
  workers in the snapshot and two `shortener-managed` VMs in gcloud, counting
  draining or STOPPING VMs too; override with `EXPECTED_WORKERS=3` only when
  auth is restored) before restarting `shortener-controller` on the manager to
  clear history and events. It changes no VMs. If a scene left a pool scaled
  up, reset waits for the scale-down first.

## Scenes

| Scene | Command | k6 part | What it does |
| --- | --- | --- | --- |
| 1 | `bash showcase/01-gateway.sh` | about 3 min (`20s` ramp, `140s` hold, `15s` ramp down) | Reset, then `run.sh gateway`: 1,500 redirects/s through ingress -> gateway -> links. The clean gateway-only autoscale scene. |
| 2 | `bash showcase/02-selfheal.sh` | about 2 min for links when recovery is prompt (`110s` k6; probe waits up to `180s`) | Reset, then `run.sh selfheal` (links pool): 50 redirects/s, deletes the only links worker 8s in, watches for the outage and replacement. Use `bash showcase/02-selfheal.sh gateway` for the gateway variant: 240s k6 and a 360s probe timeout. |
| 3 | `bash showcase/03-default.sh` | about 5m35s (`1500` rps for 150s, then `2600` rps for 120s; `20s` and `30s` ramps; `15s` ramp down) | Reset, then `run.sh default`: two-stage redirect load through gateway and links, with no login traffic and both pools capped at two. |

### Scene 1: gateway autoscale

Watch the dashboard for gateway CPU crossing 60%, Pool events showing
`Scale up Gateway 1 -> 2` about 30-40s after load starts, the new gateway
worker go Booting then Healthy (about 100s to healthy), and the HTTP edges
`Ingress -> Gateway` and `Gateway -> Links` at about 1,500 rps with 0% errors.
There is no `Gateway -> Auth` edge in the reduced topology. After load stops,
Pool events shows `Scale down Gateway 2 -> 1` and Running workers returns to 1.

Expected numbers from T-046 (recorded on the full three-pool topology):
236,638 requests, 0 failures, p95 102 ms, gateway CPU 67.5%, and a clean
1 -> 2 -> 1. This scene exercises only gateway autoscaling; links stays at
desired=1 because of the quota and the redirect-only load.

### Scene 2: links self-heal (and gateway variant)

Watch Running workers for links step 1 -> 0 -> 1, the HTTP edge error rates
for `Ingress -> Gateway` and `Gateway -> Links` spike, and Pool events show a
Self-heal row with the replacement worker.

Expected numbers from T-047 (recorded on the full three-pool topology):
50 redirects/s for 110s, 5,501 requests; first 503 at 5s after the delete
request; 302 again 100s after the delete request (95s outage); 87.16% failed
requests; replacement `shortener-links-39e2e2`; self-heal event `durationSec`
43. Desired links stays 1 and links CPU stays far below 60%, so there is no
scale event.

This is a real outage, not a zero-downtime test: the only links worker is
deleted on purpose and redirects fail until the controller replaces it. The
self-heal path is unchanged by the auth removal.

The gateway variant (`bash showcase/02-selfheal.sh gateway`) deletes the only
gateway worker at 50 rps. T-051: first 503 at 6s, 302 again at 207s (201s
outage), replacement `shortener-gateway-d8388c`, self-heal event duration 168s;
k6 9,001 requests, 92.73% failed, 7.26% of checks passed. Gateway is slower
to replace than links, so its outage is longer. See
[T-051-selfheal-gateway-report.md](../docs/testing/runs/T-051-selfheal-gateway-report.md).
If gateway were already at 2 workers, deleting one would leave the other serving;
that case has not been measured.

### Scene 3: default capped gateway+links showcase

`run.sh default` (and the no-argument `run.sh`) runs `loadtest/autoscale.js` at
1,500 redirects/s for 150s, then 2,600 redirects/s for 120s, with `LOGIN_TO=0`,
no admin credentials, a 20s ramp, a 30s stage ramp, and a 15s ramp down. It
drives ingress -> gateway -> links only; there is no auth traffic. The
preallocated VU count is 400 and the maximum is 2,000. Both pools have a
maximum of two workers.

Watch both pools scale 1 -> 2: gateway crosses 60%, and links crosses its 20%
target after it receives the larger pool. In stage 2, gateway CPU sits at about
60-62% with two workers; because the maximum is 2, it does not scale again. The
HTTP edges `Ingress -> Gateway` and `Gateway -> Links` carry the 1,500 and 2,600
rps stages with near-zero errors. Auth lanes, cards, legends, charts, and the
`Gateway -> Auth` edge are absent.

T-049 numbers: 633,509 requests, 0 failed, 100% of 1,267,018 checks, average
1,890.74 rps, p95 76.61 ms, 15 dropped iterations, max VUs 219 of 2,000 allowed;
gateway scale-up at 67.2% CPU (new worker healthy after 105s), links scale-up at
25.2% CPU (new worker healthy after 47s); both returned to 1 after load. See
[T-049-default-capped-pools-report.md](../docs/testing/runs/T-049-default-capped-pools-report.md).

T-048 is historical: it ran the old default (1,500 redirects/s plus 2 logins/s)
on the full three-pool topology. Its numbers are not the expected output of a
reduced run. See
[T-048-default-showcase-report.md](../docs/testing/runs/T-048-default-showcase-report.md).

Known limit: the 20% links target and `pool_max_conns=16` were added because
the default pool of four connections capped throughput near 1,500 rps while
links CPU stayed around 28%. Links is DB-bound, so its CPU target is lower than
gateway's. The cap of two workers per pool is intentional; sustained CPU above
target does not create a third worker.

## Quota, reset, and containment

- Quota is CPUS_ALL_REGIONS 12 and INSTANCES 8; regional CPUS 32 is not the
  binding limit. With auth not deployed, the baseline uses 7 CPU quota units
  and 5 instances across 5 VMs. Both pool maxima are now 2, so gateway 2 +
  links 2 uses 11 CPU units and 7 instances. A third worker would need 13 CPU
  units, so the quota also forbids it. Full three-pool quota arithmetic and the
  old maxima (gateway 4, auth 3, links 4) are historical.
- Reset waits for the reduced baseline, then calls the loopback-only
  `POST /dashboard/reset` endpoint through SSH on the manager. It clears
  history, events, and logs without restarting the controller or dropping xDS
  streams. It does not change VMs, pool sizes, or controller code.
- Scenes do not add load generators or change service settings. Links now
  receives `pool_max_conns=16` from the controller bootstrap and has a 20%
  per-pool target. Gateway uses the global 60% target. T-046's direct links
  scale-up used a temporary VPC load generator; that was removed afterward.
- `bash infra/gcp/down.sh` tears the stack down. The stack is left up at the
  baseline between scenes.
- No credentials are printed; the launcher reads the local admin credential
  file only when creating a link or running `auth`, and reads the SSH key
  without echoing either.
