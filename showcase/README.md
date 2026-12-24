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
| 2 | `bash showcase/02-selfheal.sh` | about 2 min when recovery is prompt (`110s` k6; probe waits up to `180s`) | Reset, then `run.sh selfheal` (links pool): 50 redirects/s, deletes the only links worker 8s in, watches for the outage and replacement. |
| 3 | `bash showcase/03-default.sh` | about 2m35s (`20s` ramp, `120s` hold, `15s` ramp down) | Reset, then `run.sh default`: 1,500 redirects/s through gateway and links, with no login traffic. |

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

### Scene 2: links self-heal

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
self-heal path is unchanged by the auth removal. The `selfheal gateway` pool
option exists but has not been run.

### Scene 3: default gateway+links showcase

`run.sh default` (and the no-argument `run.sh`) now runs `loadtest/autoscale.js`
at 1,500 redirects/s with `LOGIN_TO=0`, no admin credentials, a 20s ramp, 120s
hold, and 15s ramp down. It drives ingress -> gateway -> links only; there is
no auth traffic.

Watch the dashboard for gateway CPU crossing 60%, Pool events showing
`Scale up Gateway 1 -> 2`, and the HTTP edges `Ingress -> Gateway` and
`Gateway -> Links` at about 1,500 rps with near 0% errors. Auth lanes, cards,
legends, charts, and the `Gateway -> Auth` edge are absent. Links stays at
desired=1. After load stops, gateway scales back to 1; the next reset waits for
that.

T-048 is historical: it ran the old default (1,500 redirects/s plus 2 logins/s)
on the full three-pool topology. Its numbers (206,969 requests at 1,334.82/s,
0.00% failed, 413,646 of 413,646 checks passed, avg 62.93 ms, p95 75.14 ms,
p99 88.58 ms, 97 dropped iterations, 2m35s; gateway CPU 67.49%, auth 30.99%,
links 27.85%; edge peaks ingress-gateway 1,502 rps, gateway-auth 2.0 rps,
gateway-links 1,500 rps) are not the expected output of a reduced run, which
sends no logins.

Known limit: under the current default, gateway scales 1 -> 2 but links stays
at 1. Links CPU was about 28% at 1,500 redirects/s in the earlier measurement,
below the 60% target, so the public 1,500 rps path alone does not trigger links
autoscaling. Links 1 -> 2 needs a direct top-up on the links pool or more
redirect load; links-scale evidence remains T-046, which used a temporary load
generator and a test-only `pool_max_conns=16`, both removed afterward.

## Quota, reset, and containment

- Quota is CPUS_ALL_REGIONS 12 and INSTANCES 8. With auth not deployed, the
  baseline uses 7 CPU quota units and 5 instances across 5 VMs. Adding one
  worker to gateway and links (gateway 2 + links 2) needs 4 more CPU units and
  2 more instances: 11 CPU units and 7 instances, within 12 / 8. The
  full-topology arithmetic still applies if auth is restored: a three-pool
  baseline uses 9 CPU units and 6 instances, +1 worker on each pool needs
  15 / 9, and the configured maxima (gateway 4, auth 3, links 4) need 25 / 14.
  A Cloud Quotas preference for 32 CPUs / 16 instances was granted only the
  defaults (12 / 8); later 15 CPU / 9 instance and 25 CPU / 14 instance
  preferences were denied.
- Reset restarts the controller to clear the dashboard's five-minute history
  and events. It does not change VMs, pool sizes, or the controller code. Only
  the dashboard state is cleared.
- Scenes do not add load generators or change service settings. T-046's links
  scale-up used a temporary VPC load generator and a test-only
  `pool_max_conns=16` on links; both were removed afterward.
- `bash infra/gcp/down.sh` tears the stack down. The stack is left up at the
  baseline between scenes.
- No credentials are printed; the launcher reads the local admin credential
  file only when creating a link or running `auth`, and reads the SSH key
  without echoing either.
