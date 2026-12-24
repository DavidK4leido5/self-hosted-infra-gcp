# T-051: gateway self-heal

- Date: 2026-12-24
- Stage: reduced gateway+links showcase, both pools at 1 worker before the test
- Command used: `SELFHEAL_DURATION=180s SELFHEAL_TIMEOUT=300 bash loadtest/run.sh selfheal gateway` after `reset`
- Result: PASS. The only gateway worker was deleted and the controller created a replacement; redirects failed for 201 seconds before returning 302.

## What happened

- Worker deleted: `shortener-gateway-609c7e` (gateway, asia-southeast1-b).
- Replacement: `shortener-gateway-d8388c`; links worker `shortener-links-09aed0` stayed healthy and unchanged.
- First non-302 response: HTTP 503, 6s after the delete request.
- 302 returned 207s after the delete request; observed outage 201s.
- Self-heal event in the snapshot: before=0, after=1; event `durationSec` was 168s, from the replacement starting to it becoming healthy.
- k6: 50 redirects/s for 180s; 9,001 requests, 8,347 failed (92.73%), 7.26% of checks passed; p95 71.54 ms; VUs 3 of 20; `--no-thresholds`, exit 0.
- The test passed because it observed a failure, then a 302, a new worker name, and the new self-heal event.

## Why the outage is longer than links (T-047)

- Gateway deletes the only gateway worker while pool minimum is 1, so ingress has no gateway endpoint and every redirect returns 503 until the replacement is healthy.
- Gateway boot includes Docker, the local Envoy sidecar, and readiness; this replacement took 168s to become healthy, versus 43s for the links replacement in T-047.
- The old gateway disappears from ingress xDS and the controller adds the replacement once its probe passes. The 30s unhealthy grace and 2s probe interval are part of the gap.
- The runner's gateway defaults are now 240s of k6 and a 360s probe timeout, because the original 150s/180s defaults were too short for the observed 207s recovery. The measured run used 180s/300s overrides.

## What this shows about self-heal

- Self-healing is separate from autoscaling: CPU stayed near 0% and no scale event happened; the controller replaced a missing worker at desired=1.
- A min=1 pool has a real outage when its only worker is deleted. Gateway is slower to replace than links, so the outage is longer.
- If gateway were already at 2 workers, deleting one would leave the other serving and self-heal would replace the bad one without a full outage. That case has not been measured.

## Evidence

- [T-051-selfheal-gateway.txt](T-051-selfheal-gateway.txt)
- [T-051-selfheal-gateway.png](T-051-selfheal-gateway.png)
