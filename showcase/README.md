# Three-scene live showcase

Three wrappers run the GCP stack live from Git Bash. Each scene calls
`bash loadtest/run.sh reset` first, so the dashboard's five-minute history and
events belong to that scene, then runs one `loadtest/run.sh` mode. Total
duration depends on the reset wait; the k6 part is listed for each scene.

## Prerequisites

- Stack up at the baseline: manager, two ingress VMs, and one healthy worker
  each for gateway, auth, and links (gateway/auth/links desired=1).
- `gcloud` authenticated against the project, k6 installed (or `K6_BIN` set),
  the admin credential file and the SSH key used by `loadtest/run.sh`.
- Live dashboard: https://davidk4leido5.github.io/self-hosted-infra-gcp/
  (Live, API source), over its 5-minute window.
- Optional preflight: `bash loadtest/run.sh smoke` (30 redirects/s for 20s).
  It does not reset anything. Do not run it during a scene.
- Run scenes one at a time. `reset` waits for the baseline (three healthy
  workers in the snapshot and three `shortener-managed` VMs in gcloud, counting
  draining or STOPPING VMs too) before restarting `shortener-controller` on the
  manager to clear history and events. It changes no VMs. If a scene left a pool scaled up, reset waits for
  the scale-down first.

## Scenes

| Scene | Command | k6 part | What it does |
| --- | --- | --- | --- |
| 1 | `bash showcase/01-gateway.sh` | about 3 min (`20s` ramp, `140s` hold, `15s` ramp down) | Reset, then `run.sh gateway`: 1,500 redirects/s through ingress -> gateway -> links. The clean gateway-only autoscale scene. |
| 2 | `bash showcase/02-selfheal.sh` | about 2 min when recovery is prompt (`110s` k6; probe waits up to `180s`) | Reset, then `run.sh selfheal` (links pool): 50 redirects/s, deletes the only links worker 8s in, watches for the outage and replacement. |
| 3 | `bash showcase/03-default.sh` | about 2m35s (`20s` ramp, `120s` hold, `15s` ramp down) | Reset, then `run.sh default`: 1,500 redirects/s + 2 logins/s through gateway, links, and auth. |

### Scene 1: gateway autoscale

Watch the dashboard for gateway CPU crossing 60%, Pool events showing
`Scale up Gateway 1 -> 2` about 30-40s after load starts, the new gateway
worker go Booting then Healthy (about 100s to healthy), and the HTTP edges
`Ingress -> Gateway` and `Gateway -> Links` at about 1,500 rps with 0% errors.
`Gateway -> Auth` stays at zero because this scene sends no logins. After load
stops, Pool events shows `Scale down Gateway 2 -> 1` and Running workers
returns to 1.

Expected numbers from T-046: 236,638 requests, 0 failures, p95 102 ms, gateway
CPU 67.5%, and a clean 1 -> 2 -> 1. This scene exercises only gateway
autoscaling; links and auth stay at desired=1 because of the quota and the
redirect-only load.

### Scene 2: links self-heal

Watch Running workers for links step 1 -> 0 -> 1, the HTTP edge error rates
for `Ingress -> Gateway` and `Gateway -> Links` spike, and Pool events show a
Self-heal row with the replacement worker.

Expected numbers from T-047: 50 redirects/s for 110s, 5,501 requests; first
503 at 5s after the delete request; 302 again 100s after the delete request
(95s outage); 87.16% failed requests; replacement
`shortener-links-39e2e2`; self-heal event `durationSec` 43. Desired links
stays 1 and links CPU stays far below 60%, so there is no scale event.

This is a real outage, not a zero-downtime test: the only links worker is
deleted on purpose and redirects fail until the controller replaces it. The
`selfheal gateway` pool option exists but has not been run.

### Scene 3: default full-stack

Watch the dashboard for gateway CPU crossing 60%, Pool events showing
`Scale up Gateway 1 -> 2` (in T-048 at 11:47:33, 96s to healthy), and the HTTP
edges: `Ingress -> Gateway` about 1,500 rps, `Gateway -> Links` about 1,500
rps, and `Gateway -> Auth` about 2 rps, all near 0% errors. Auth and links
stay at desired=1. After load stops, gateway remains desired=2 briefly until
the controller scales it back to 1; the next reset waits for that.

Expected numbers from T-048: 206,969 requests at 1,334.82/s, 0.00% failed,
413,646 of 413,646 checks passed, avg 62.93 ms, p95 75.14 ms, p99 88.58 ms, 97
dropped iterations, k6 exit 0, 2m35s. Snapshot peaks: gateway CPU 67.49%,
auth 30.99%, links 27.85%. HTTP edge peaks: ingress-gateway 1,502 rps at p95
9.94 ms, gateway-auth 2.0 rps at p95 487.5 ms, gateway-links 1,500 rps at p95
9.88 ms.

Caveat: only gateway scales in this scene. Auth is kept at 2 logins/s on
purpose, and links reaches only about 28% CPU at 1,500 redirects/s. This
scene does not trigger links autoscaling; T-046 is the links-scale evidence.

## Quota, reset, and containment

- Quota is CPUS_ALL_REGIONS 12 and INSTANCES 8. The baseline uses 9 CPU quota
  units and 6 instances, leaving room for one extra e2-standard-2. Scaling all
  three pools by one worker each needs 15 CPU units and 9 instances. The
  configured maxima (gateway 4, auth 3, links 4) need 25 CPU units and 14
  instances. A Cloud Quotas preference for 32 CPUs / 16 instances was granted
  only the defaults (12 / 8); later 15 CPU / 9 instance and 25 CPU / 14 instance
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
  file and SSH key without echoing them.
