# T-050: capped capacity staircase

- Date: 2026-12-24
- Stage: gateway+links showcase, capped at 2 workers per pool, links pool 16 and target 20%
- Command: `bash loadtest/run.sh capacity` after `bash loadtest/run.sh reset`
- Result: no k6 thresholds by design. The system serves 2,600 rps cleanly; latency and errors climb from roughly 3,000 rps upward. The highest sustained throughput observed was about 3,700 rps, at 7% errors and 2 second p95.

## Profile

- Warm-up: 1,500 rps for 260s, so both pools reach and hold 2 healthy workers before measurement.
- Steps: 3,000, 3,300, 3,600, and 4,000 redirects/s, each with a 15s ramp and a 45s hold.
- Ramp down: 15s. Total 8m55s; thresholds disabled; VUs preallocated 600, maximum 5,000.
- `logs`: [T-050-capacity-staircase-k6.txt](T-050-capacity-staircase-k6.txt), [T-050-capacity-staircase-summary.json](T-050-capacity-staircase-summary.json), [T-050-capacity-staircase.png](T-050-capacity-staircase.png).

## Overall k6 result

- 1,230,767 requests; 30,379 failed (2.46%); 2,401,776 of 2,461,534 checks passed (97.53%).
- Average 2,300.31 requests/s across warm-up and all steps; p95 2.09s, p99 3.17s, avg 414ms.
- 20,006 dropped iterations; max VUs 4,114 of 5,000 allowed (preallocated 600).
- Both pools stayed at 2. No quota errors.

## Stage observations

Dashboard samples are rolling windows, so the first high-stage average still contains warm-up data. The stage table is directional; the late 3,000-target samples and the T-049 2,600 result bracket the knee.

| Target | Observed rps | p95 | Errors | Gateway CPU | Links CPU |
| --- | --- | --- | --- | --- | --- |
| Warm-up 1,500 | 1,500 | 8 ms | 0% | 43% | 12% |
| 3,000 | 2,093 avg, 2,870 late | 804 ms avg, 1.94s late | 0.27% avg, 1.48% late | 66-75% | 19-20% |
| 3,300 | 3,209 | 2.06s | 4.23% | 82% | 21% |
| 3,600 | 3,611 | 2.04s | 7.06% | 88% | 22% |
| 4,000 | 3,488 | 2.10s | 4.00% | 83% | 22% |

- Gateway scaled 1 -> 2 at 66.2% CPU; new worker healthy after 104s. Links scaled 1 -> 2 at 20.1% CPU; new worker healthy after 47s.
- The 3,600-target step delivered the highest throughput, about 3,611 rps, but with 7.06% failed requests and 2.04s p95.
- At the 4,000 target, delivered throughput fell to 3,488 rps while errors remained 4%: added offered load turned into queueing rather than useful service.
- At the top end both ingress VMs and gateway are saturated: GCP Monitoring shows ingress-1 at 99.8% and ingress-2 at 101.1% (e2-medium is shared-core, so values near or above 100% mean no headroom), gateway workers at 80.8% and 93.9%, and links near 32%. Gateway is not the sole bottleneck; ingress and gateway are co-bottlenecks.

## Interpretation

- Clean operating point: 2,600 rps, from T-049: 633,509 requests, 0 failures, p95 76.61 ms, gateway 60.6-62.3% CPU at the two-worker cap.
- Knee: between 2,600 and roughly 3,000 rps. At the end of the 3,000-target step, 2,870 rps already showed p95 1.94s and 1.48% errors.
- Upper usable throughput: about 3,600-3,700 rps delivered, but not healthy: p95 about 2s and roughly 7% errors.
- There is no single hard maximum; it depends on the SLO. Under a strict 0-error, low-latency SLO, 2,600 rps is the validated point. A latency-tolerant 2s SLO tops out around 3,000-3,100 rps. Above that the service sheds requests.
- These are capped-pool results only. A third worker per pool is blocked by the global CPU quota and by the intentional `max: 2` cap.

## Method notes

- The first capacity attempt used a 150s warm-up. Gateway boot took 181s under load, so its 3,000 step overlapped a booting worker. The capacity profile now uses a 260s warm-up. The clean rerun used 260s and both workers were healthy before the first measured step.
- Dashboard RPS is a rolling rate, so the 3,000-target average includes the 1,500 warm-up. Late-stage samples are the better read for that target.
- `run.sh capacity` is a diagnostic, not a pass/fail showcase scene. It disables k6 thresholds so saturation is visible as data.
