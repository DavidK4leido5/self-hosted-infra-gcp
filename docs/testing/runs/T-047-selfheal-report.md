# T-047: k6 self-heal test for the links pool

- Date: 2026-12-24 (Asia/Manila)
- Stack: GCP regional anycast NLB 136.85.103.35, two fixed Envoy ingress VMs, manager, and gateway/auth/links worker pools
- Public URL: https://136.85.103.35.sslip.io
- Dashboard: https://davidk4leido5.github.io/self-hosted-infra-gcp/ (Live, API source)
- Snapshot: https://136.85.103.35.sslip.io/dashboard/snapshot
- Commit: working tree (loadtest/run.sh and docs)
- Command: `bash loadtest/run.sh selfheal`
- Result: PASS for links self-heal. Deleting the only worker caused a real 95s outage; the controller replaced it and redirects recovered.

## What the test does

`loadtest/run.sh` is a Git Bash launcher for the GCP k6 tests. For `selfheal` it:

- discovers the public URL from the `shortener-nlb-https` forwarding rule and finds a working link code (`yavwojpk`, created through the admin API if needed);
- runs `loadtest/redirect.js` at 50 redirects/s constant for 110s in the background, with `--no-thresholds`;
- waits 8s, then deletes the single RUNNING links worker with gcloud in the background while probing the redirect URL every 2s;
- records the first non-302 response (HTTP 503) and the first 302 after it;
- after k6 ends, requires a new RUNNING worker name and an increase in self-heal events in the public snapshot.

It refuses to start unless the target pool has exactly one RUNNING worker, and
it never prints credentials. It does not change the controller or any pool
setting; the normal controller self-heal path does the replacement. The
optional pool argument is `links` (default) or `gateway`. Only `links` was run.

## How to run

From Git Bash with gcloud authenticated against the project:

    bash loadtest/run.sh selfheal
    bash loadtest/run.sh selfheal gateway   # optional pool, wired but not run

`loadtest/run.sh help` lists modes and overrides. See the README Load tests
section for the other modes (`gateway`, `smoke`, `auth`) and the environment
overrides.

## Results and timeline

Times are local (Asia/Manila) from the launcher output.

| Time | Event |
| --- | --- |
| about 10:50:49 | `gcloud compute instances delete shortener-links-25936c --zone=asia-southeast1-b` requested in the background, 8s after k6 started |
| 10:50:54 | First non-302 response: HTTP 503, 5s after the delete request |
| 10:52:29 | Redirect 302 again, 100s after the delete request; observed outage 95s |

- Baseline snapshot self-heal events: 1. After the run: 2.
- Deleted worker: `shortener-links-25936c` (asia-southeast1-b). New RUNNING worker: `shortener-links-39e2e2`, healthy.
- Snapshot event: action `self-heal`, service `links`, vmName `shortener-links-25936c`, replacement `shortener-links-39e2e2`, reason "Observed worker replacement: shortener-links-25936c replaced by shortener-links-39e2e2 at desired 1 (CPU 0.0%, target 60%)", `durationSec` 43.
- k6: 5,501 requests and 5,501 iterations over 110s at 49.98/s. 706 redirects returned 302; 4,795 failed. `http_req_failed` 87.16% (4,795 of 5,501).
- Checks: 11,002 total (two per request), 1,412 succeeded (12.83%), 9,590 failed (87.16%). `redirect status is 302` and `location is expected` each had 706 ok and 4,795 fail.
- Latency: avg 95.81ms, p95 127.73ms, p99 137.89ms, max 166.03ms. Successful responses averaged 64.1ms with p95 75.68ms.
- k6 exited 0 because `--no-thresholds` disables its default thresholds. The launcher's own checks (outage seen, recovery seen, new worker, new event, k6 exit 0, gcloud delete exit 0) produced `SELFHEAL PASS`.

### Why the failure rate is high

Links has `desired=1` and one RUNNING worker. Deleting that worker leaves no
endpoint for the pool, so the gateway returns 503 for redirects until the
controller creates and readies a replacement. k6 keeps sending 50 redirects/s
through the whole window, so every failed request counts. The 87.16% failure
rate is the expected signature of a min=1 pool with its only worker removed,
not a script or controller failure. This is not a zero-downtime test. Raising
the links minimum, or keeping a spare worker, would be needed for that. This
run did not change the controller or pool sizes.

### Controller behavior

Self-heal is independent of CPU. The controller probes every worker's
`/readyz` every 2s. A failed probe removes the endpoint from Envoy immediately,
which is why redirects get 503 instead of reaching the deleted VM. The
controller waits its unhealthy grace (30s) and then replaces the worker.
Desired capacity does not change: links stayed at desired 1, and the
dashboard's Running workers per pool chart steps from 1 to 0 and back to 1
while gateway and auth stay at 1. The new worker `shortener-links-39e2e2`
became healthy, and the snapshot recorded the self-heal event above with
`durationSec` 43. The dashboard Pool events row showed the self-heal at
10:51:46 with 43s to healthy. Pool CPU stayed far below the 60% scale target
(0.3% peak at the snapshot), so there was no scale event.

## Dashboard reading

![Self-heal event on the live dashboard](T-047-selfheal.png)

The live page is on a 5-minute window, about 10:49 to 10:53 local. At snapshot
time:

- **Worker pools**: 3 of 11 workers; gateway, auth and links are all healthy. The links card shows the replacement `shortener-links-39e2e2`; gateway is `shortener-gateway-2bf49a` and auth is `shortener-auth-29cbce`.
- **Running workers per pool**: the links line drops from 1 to 0 for the outage and returns to 1; gateway and auth stay flat at 1.
- **Pool events**: one row at 10:51:46, Pool Links, Action Self-heal, reason "Observed worker replacement: shortener-links-25936c replaced by shortener-links-39e2e2 at desired 1 (CPU 0.0%, target 60%)", To healthy 43s.
- **Pool CPU vs thresholds**: links CPU shows a small bump well below the 60% target; there is no scale-up.
- **Inter-service HTTP**: Ingress -> Gateway and Gateway -> Links both read 33.1 req/s at snapshot, with error rates 93.90% and 93.95%. Gateway -> Auth is 0.00% because this run sends only redirects. The requests/sec chart collapses to zero during the outage and climbs again as the replacement comes up; the error-rate cards spike over the same window. These are snapshot values from the live page and differ from the end-of-run 87.16% in the k6 summary; k6 counts every request and check over the whole run.
- **Live logs**: two derived controller self-heal entries appear, matching the snapshot self-heal count of 2 after the run (one from the earlier run below).

The self-heal row, the worker count step, and the error-rate spike belong to
the same outage window. The event is controller-derived from status samples,
not a raw application log or a per-request trace.

## Earlier run

An earlier links self-heal run replaced `shortener-links-c6d7fa` with
`shortener-links-25936c` and created the first snapshot self-heal event, which
is why the final run's baseline count was 1. That run had about 69% failed
requests, and its timing included the launcher waiting on the gcloud delete.
The launcher was then changed to run the gcloud delete in the background so the
probe could observe the outage during the delete. The final run above
(`shortener-links-25936c` -> `shortener-links-39e2e2`) is the primary evidence.

## How this differs from the autoscaling test

- T-046 drives load until pool CPU crosses 60%, then checks that the controller adds a worker (1 -> 2) and removes it after load. It tests the CPU autoscaler.
- T-047 uses modest load (50 redirects/s, pool CPU 0.3% at snapshot) and deletes a worker by hand. It tests the `/readyz` probe and unhealthy replacement path. Desired capacity stays 1 and there is no scale event.
- T-046 keeps serving during scale-up and records near-zero errors. T-047 deliberately removes the only worker and accepts an outage with high 503 errors until recovery.
- T-046 hit the project CPU and instance quota when two pools wanted to scale. T-047 stayed inside it because links kept desired=1 and no other pool was scaling. A self-heal replacement while another pool holds the single spare e2-standard-2 allowed by the 12 CPU / 8 instance quota could still be blocked; that case was not run.

## Caveats

- **Min=1 means a real outage.** This run does not show zero downtime. It shows the controller detecting and replacing a deleted worker.
- **Gateway mode is wired but not run.** `bash loadtest/run.sh selfheal gateway` exists and uses a 150s duration, but only links self-heal has evidence.
- **Exactly one RUNNING worker is required.** The launcher refuses when the pool has 0 or more than 1 workers, so wait for autoscaling to settle first.
- **Quota.** Only one extra e2-standard-2 fits under the current project quota; see T-046 and the README Deferred improvements.
- **No controller changes.** The test verifies the behavior as built. It did not fix, tune, or restart the controller.
- **k6 exit code is not the verdict.** `--no-thresholds` makes k6 exit 0 even with 87.16% failed requests. The launcher's explicit checks are the pass criteria.
- **Snapshot history is 5 minutes.** The baseline count of 1 came from the earlier run. Older events fall out of the window.

## Final state

The stack was left up at the six-VM baseline: gateway, auth and links each
desired 1 and healthy. The links worker is `shortener-links-39e2e2`. The public
URL is unchanged and no temporary resources were added. No controller or pool
configuration was changed. Use `bash infra/gcp/down.sh` to tear the stack down.

## Evidence

- [T-047-selfheal-links.txt](T-047-selfheal-links.txt): full launcher and k6 output for the final run
- [T-047-selfheal.png](T-047-selfheal.png): live dashboard, 5-minute window, self-heal event row, worker count step, and error rates
- [T-046-autoscale-report.md](T-046-autoscale-report.md): autoscaling test for comparison
- [loadtest/run.sh](../../loadtest/run.sh): one-command launcher
- [loadtest/redirect.js](../../loadtest/redirect.js): constant-rate redirect script used by `selfheal`
