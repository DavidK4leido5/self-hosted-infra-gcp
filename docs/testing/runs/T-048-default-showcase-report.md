# T-048: default full-stack showcase and three-scene wrappers

- Date: 2026-12-24 (Asia/Manila)
- Stack: GCP regional anycast NLB 136.85.103.35, two fixed Envoy ingress VMs, manager, and gateway/auth/links worker pools
- Public URL: https://136.85.103.35.sslip.io
- Dashboard: https://davidk4leido5.github.io/self-hosted-infra-gcp/ (Live, API source)
- Snapshot: https://136.85.103.35.sslip.io/dashboard/snapshot
- Commit: working tree (loadtest/run.sh, showcase/, docs)
- Command: `bash showcase/03-default.sh` (reset, then `bash loadtest/run.sh default`)
- Result: PASS, with a quota caveat. The full-stack default mode ran cleanly, 206,969 requests and 0.00% failures, and the gateway scaled 1 -> 2. Auth and links stayed at desired=1 below the 60% target; this run does not exercise links autoscaling.

## What changed

- `loadtest/run.sh` default mode (no argument, or `default`) is now the full-stack showcase, not the gateway-only test. It runs `loadtest/autoscale.js` with `REDIRECT_TO=1500`, `LOGIN_TO=2`, `RAMP_UP=20s`, `HOLD=120s`, `RAMP_DOWN=15s`, `PRE_VUS_REDIRECTS=150` (`MAX=600`), and `PRE_VUS_LOGINS=20` (`MAX=40`). It needs a working link and admin credentials, and drives gateway+links through redirects and gateway+auth through logins. The k6 part lasts about 2m35s.
- `gateway` is now an explicit mode (1,500 redirects/s, 140s hold). `reset` is a new mode; `help` and usage text were updated.
- `showcase/01-gateway.sh` = reset, then `run.sh gateway`; `showcase/02-selfheal.sh` = reset, then `run.sh selfheal` (links); `showcase/03-default.sh` = reset, then `run.sh default`. Each wrapper passed `bash -n`. Only `03-default.sh` was run end to end in this test. The gateway-only k6 logic was validated earlier in T-046, links self-heal in T-047, and reset itself was validated in this run.

## Result

| k6 metric | Value |
| --- | --- |
| Requests / iterations | 206,969 at 1,334.82/s |
| Failed requests | 0.00% (0 of 206,969) |
| Checks | 413,646 of 413,646 passed (100%) |
| Latency | avg 62.93 ms, p90 72.37 ms, p95 75.14 ms, p99 88.58 ms, max 422.54 ms |
| Dropped iterations | 97 |
| VUs | max 120; vus_max 228 |
| Exit code | 0 |
| Duration | 2m35s |

## Timeline

Times are local (Asia/Manila) from the screenshot and logs.

| Time | Event |
| --- | --- |
| 11:46:41 | Reset restarted the controller and its collector; dashboard history and events were cleared and no VMs were changed. |
| 11:47:33 | Pool event: Scale up Gateway 1 -> 2, reason "Average CPU 65.8% at or above 60% target"; 96s to healthy. |
| 11:49:56 | Dashboard screenshot near the end of the ramp-down: gateway 2/4 healthy, auth 1/3, links 1/4. |
| about 11:50 | k6 finished 2m35s with exit 0. Gateway was left desired=2 with both workers healthy; it scales back to 1 after load stops, and a following reset waits for that baseline. |

## Graph and edge values

- Snapshot peaks: gateway CPU 67.49%, auth 30.99%, links 27.85%.
- HTTP edge peaks: ingress-gateway 1,502 rps at p95 9.94 ms; gateway-auth 2.0 rps at p95 487.5 ms; gateway-links 1,500 rps at p95 9.88 ms. Error rate was 0.00% on all three edges in the saved last point; k6 recorded 0.00% over the whole run.
- Pool event: Scale up Gateway 1 -> 2, reason "Average CPU 65.8% at or above 60% target", durationSec 96, at 11:47:33. Auth and links stayed at desired=1.
- The screenshot was taken near the end of the ramp-down, so it shows tail values (429.5 rps, current gateway CPU 0.4%, and edge cards at 429.5 / 0.7 / 428.9 rps) rather than the peaks. The event row, the Running workers step to 2, and the CPU graph show the gateway scale-up; the peak numbers above come from the run summary.

![Live dashboard with gateway scaled to 2 workers](T-048-default-showcase.png)

The dashboard at 11:49:56 on 2026-12-24, near the end of the run. Gateway is 2/4 healthy, auth is 1/3, and links is 1/4. The Pool events row shows the gateway scale-up at 11:47:33. Current values on the cards read low because the load is ending.

## Why only gateway scaled

- Gateway is the first pool to reach the 60% CPU target under this mix: it crosses 60% at about 1,300-1,500 redirects/s. Auth stayed at 30.99% peak with 2 logins/s, and links stayed at 27.85% peak while carrying 1,500 redirects/s.
- The project quota is CPUS_ALL_REGIONS 12 and INSTANCES 8. The baseline uses 9 CPU quota units and 6 instances, so only one extra e2-standard-2 fits. Gateway took that single spare worker; a second pool could not scale at the same time.
- Links would need roughly 3,300 redirects/s to reach the 60% CPU target, and auth is deliberately kept at 2 logins/s so Argon2id work does not dominate the run. Links autoscaling live is documented in T-046, using a temporary VPC load generator and a test-only `pool_max_conns=16` setting on links, both removed afterward. This default run does not show it.
- Auth and links remained healthy at desired=1 throughout.

## How this differs from the gateway and self-heal tests

- **Gateway test (`bash loadtest/run.sh gateway`, scene 01).** Redirects only (`LOGIN_TO=0`), 1,500 rps, 140s hold, about 3 min. T-046 recorded 236,638 requests, 0 failures, p95 102 ms, gateway CPU 67.5%, and a clean 1 -> 2 -> 1, with the second worker healthy after 100s and deleted after load stopped. T-048 adds 2 logins/s through gateway -> auth and shortens the hold to 120s; it recorded 206,969 requests, 0 failures, p95 75.14 ms, gateway CPU 67.49%, and the same gateway 1 -> 2 scale-up. Because the hold is shorter, the run ends while gateway is still at desired=2; the scale-down happens after the load and a following reset waits for it.
- **Self-heal test (`bash loadtest/run.sh selfheal`, scene 02).** T-047 runs 50 redirects/s, deletes the only links worker 8s in, and accepts a real outage: first 503 at 5s, 302 again 100s after the delete request (95s outage), 87.16% failed requests, replacement `shortener-links-39e2e2`, and a self-heal event at desired=1. T-048 deletes no worker, has 0.00% failures, and tests the CPU autoscaler, not the replacement path.
- **T-046 auth and links phases.** T-046 forced auth to scale at 8 logins/s (with 600 redirects/s) and links to scale using direct load and a temporary DB pool setting, in sequential phases because of the quota. T-048 is the showcase default mix that fits inside the current quota: gateway scales, while auth and links carry real traffic but stay below target.

## Reset race found and fixed

After the default run, the first reset implementation waited for snapshot healthy count 3 and gcloud `RUNNING` `shortener-managed` count 3. That matched while the scaled-in gateway worker was still STOPPING, so the restart saw two existing gateway workers, initialized gateway at desired=2, and created `shortener-gateway-ae9bf1` briefly before scaling back down. The fix counts all managed worker instances, including draining/STOPPING ones. A retested reset at baseline left all pools desired=1, three healthy workers, events=0, and history=4. This was a reset verification issue after the measured k6 run; the T-048 k6 metrics are unaffected.

## Final state and cleanup

Reset changes no VMs. After the run gateway was desired=2 with both workers healthy; the controller scales it back to 1 after load stops, and the next `reset` waits for the fully cleaned one-worker baseline (including any draining/STOPPING instance). The retested reset after the fix left all pools desired=1, events=0, and history=4. The stack is left up on the same public URL; tear it down with `bash infra/gcp/down.sh`.

## Evidence

- [T-048-default-showcase-summary.txt](T-048-default-showcase-summary.txt): k6 summary, snapshot peaks, HTTP edge peaks, and event facts
- [T-048-default-showcase.log](T-048-default-showcase.log): full k6 output for the default run
- [T-048-default-showcase.png](T-048-default-showcase.png): live dashboard at 2 gateway workers with the scale-up event
- [T-046-autoscale-report.md](T-046-autoscale-report.md): gateway, auth, and links autoscaling evidence, including the links scale-up
- [T-047-selfheal-report.md](T-047-selfheal-report.md): links self-heal evidence
- [showcase/README.md](../../../showcase/README.md): three-scene runbook
- [loadtest/run.sh](../../../loadtest/run.sh): launcher with default, gateway, reset, selfheal, smoke, auth, and help modes
