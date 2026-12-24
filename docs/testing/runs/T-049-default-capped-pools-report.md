# T-049: capped two-worker default test

- Date: 2026-12-24
- Stage: gateway+links showcase, pool caps, links DB pool and per-pool target, two-stage default load
- Result: PASS. Both pools scaled from 1 to 2, stayed capped at 2, and carried 2,600 redirects/s with zero failed requests.
- Public URL: https://34.126.165.106.sslip.io
- Command: `bash showcase/03-default.sh` (reset, then `bash loadtest/run.sh default`)

## What changed

- `infra/gcp/pools.json`: gateway and links `max` are now 2, not 4. Gateway target is the global 60%; links has a per-pool target of 20% so a DB-bound links worker can scale before its CPU reaches 60%.
- Links workers now receive `pool_max_conns=16` in `DATABASE_URL` from the controller bootstrap. The old default of 4 connections capped redirect throughput and held links CPU around 28%.
- `loadtest/autoscale.js` supports an optional second redirect plateau (`PEAK_TO`, `PEAK_RAMP`, `PEAK_HOLD`). The default test is now 1,500 rps for 150s, then 2,600 rps for 120s, with 20s/30s ramps and a 15s ramp down (about 5m35s).
- Default VUs are now preallocated 400, maximum 2,000. VUs were not the earlier limiter: the last 1,500 rps run used at most 159 of 600 max VUs and dropped 48 iterations. The request target and hold time were the limiters.
- Reset no longer restarts the controller. `POST http://127.0.0.1:8080/dashboard/reset` is loopback-only and clears history, events, and logs while leaving xDS streams and sidecars connected.

## k6 result

- 633,509 requests, 0 failed, 100% of 1,267,018 checks passed.
- Average 1,890.74 requests/s; p95 76.61 ms, p99 85.63 ms, avg 63.87 ms, max 677.57 ms.
- 15 dropped iterations; max VUs 219, with 400 preallocated and 2,000 allowed.
- All three thresholds passed; exit 0; 5m35s.
- Evidence: [T-049-default-capped-pools-k6.txt](T-049-default-capped-pools-k6.txt), [T-049-default-capped-pools-summary.json](T-049-default-capped-pools-summary.json).

## Scaling and CPU

- Gateway: Scale up 1 -> 2 at 67.2% CPU; new worker healthy after 105s. After the new gateway was healthy, gateway CPU fell to about 39% at 1,500 rps.
- Links: Scale up 1 -> 2 at 25.2% CPU; new worker healthy after 47s.
- Stage 2 (2,600 rps): gateway stayed at 2 workers with CPU about 60.6-62.3%, above the 60% target. Because the pool max is 2, it did not scale again; this is the intended capped behavior.
- Links reached 2 workers and stayed at 2; CPU was about 19-31%. Its CPU is lower because the service waits on Postgres; links target is 20%.
- Peak pool CPU during the run: gateway 67.2%, links 31.8%. Peak HTTP latency 9 ms, peak error rate 0.00%.
- GCP Monitoring CPU for the 2,600 rps stage: ingress-1 peaked at 70.4% and ingress-2 at 80.0%, higher than the gateway pool (about 61%) and links. Ingress is already a co-bottleneck at the clean operating point.
- Scale-down 2 -> 1 happened for both pools after load ended; the stack returned to the two-worker baseline.
- Uses 11 of 12 global CPU quota units and 7 of 8 instances (`CPUS_ALL_REGIONS` is still the binding 12 limit; regional CPUS 32 is not). No quota error occurred because both pools were capped at 2.
- Dashboard evidence: [T-049-default-capped-pools.png](T-049-default-capped-pools.png). It was captured near the end of scale-down; the event rows and k6 summary carry the measured numbers.

## Findings and limits

- The cap is a product decision, not a capacity claim: two workers per pool are the maximum this showcase will use, so sustained above-target CPU does not create a third VM.
- Links target 20% is deliberately lower than gateway 60%. Links is DB-bound; the CPU target only works once the connection pool is large enough.
- Restarting the controller drops the gateway sidecar's xDS stream. In this run the sidecar did not reconnect, so the reset path was changed to clear the dashboard without restarting the controller. A controller binary deploy still needs a gateway worker restart so its sidecar reconnects.
- The reset endpoint is reachable only from loopback. It was called through SSH on the manager during the run.

## Evidence

- [T-049-default-capped-pools-k6.txt](T-049-default-capped-pools-k6.txt)
- [T-049-default-capped-pools-summary.json](T-049-default-capped-pools-summary.json)
- [T-049-default-capped-pools.png](T-049-default-capped-pools.png)
