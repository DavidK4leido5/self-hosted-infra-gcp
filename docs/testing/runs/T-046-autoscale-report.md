# T-046: k6 autoscaling test and dashboard graph report

- Date: 2026-12-24 (Asia/Manila)
- Stack: GCP regional anycast NLB 136.85.103.35, two fixed Envoy ingress VMs, manager, and gateway/auth/links worker pools
- Public URL: https://136.85.103.35.sslip.io
- Dashboard: https://davidk4leido5.github.io/self-hosted-infra-gcp/ (Live, API source)
- Snapshot: https://136.85.103.35.sslip.io/dashboard/snapshot
- Deployed code: 26886cf (live snapshot, upstream HTTP metrics, dashboard HTTP graph, k6 script)
- Result: PASS for scale-up and scale-down on gateway, auth, and links. Two constraints were found and documented below: the GCP project CPU/instance quota blocks scaling all pools at once, and the links DB connection pool default of 4 keeps redirect traffic CPU-bound at about 28%.

## What happened, in one paragraph

After the live snapshot and HTTP graph were deployed, k6 drove the public anycast endpoint and the links worker. Gateway crossed 60% CPU at 1,500 redirect/s and scaled 1 -> 2; its CPU fell to 37% after the second worker was healthy. Auth crossed 100% CPU under 8 logins/s (Argon2id) and scaled 1 -> 2. Links reached 63.5% CPU only after a test-only DB pool setting was raised; it then scaled 1 -> 2. All three pools returned to 1 worker when the load stopped. The first mixed run exposed a hard project quota: only one extra e2-standard-2 fits at a time, so simultaneous gateway+auth scaling failed with a GCE 403. The link pool was additionally DB-connection-bound at its default pool size and could not reach the CPU target without the temporary pool change. The architecture itself was left as built; ingress autoscaling remains a deferred improvement.

## The dashboard graphs and what they showed

The live page polls the snapshot API every two seconds. The relevant panels are:

- **Requests / sec, Peak pool CPU, p95 latency, Error rate** across the top, from gateway server metrics.
- **Pool scaling**: CPU by pool with 60% target and 30% scale-in lines, running workers per pool, and the event table.
- **Inter-service HTTP**: ingress -> gateway, gateway -> auth, and gateway -> links, each with current RPS, p95, error rate and time series.
- **Prometheus metrics**: per-pool CPU, memory, network and latency history.
- **Live logs**: controller-derived scale and replacement records, plus the event selection that marks the selected event on every chart.

### Gateway: clean 1 -> 2 -> 1

![Gateway scale-up at 1,500 rps, 67.5% pool CPU](T-046-gateway-scale-up.png)

At 09:46:37 the gateway pool was 1 of 4 workers, CPU was 67.5% (controller reason: Average CPU 67.7% at or above 60% target), requests were 1,499.4/s, p95 was 50 ms and error rate was 0.00%. The event table recorded **Scale up Gateway 1 -> 2**, and the new worker `shortener-gateway-312595` appeared as Booting under the existing healthy worker `shortener-gateway-2bf49a`.

The inter-service HTTP panel showed the path clearly: **Ingress -> Gateway 1,499.4 rps, p95 50 ms, 0.00% error** and **Gateway -> Links 1,499.4 rps, p95 50 ms, 0.00% error**; Gateway -> Auth was zero because this phase had no auth traffic. This confirms that the public load went through the NLB, ingress Envoy, gateway and localhost sidecar, and then directly to links, and that the gateway HTTP and upstream metrics agree.

Once the second gateway was healthy (about 100 s after the scale event), CPU on the two gateway workers was 37.5% and 36.6% (pool 37.3%), requests were 1,483.2/s, p95 was 47 ms and error rate stayed 0.00%. The k6 run accumulated 236,638 redirects at 1,351.9 req/s average, 0.00% failed requests, p95 102.1 ms and 136 dropped iterations; k6 exited 0. After the load ended, the controller recorded **Scale down Gateway 2 -> 1** at 0.6% CPU; the second worker was drained and deleted.

### Auth: saturated at 100%, then blocked by quota at 2 -> 3

![Auth scale-up and quota-blocked third-worker attempt](T-046-auth-scale-up.png)

The auth phase started at 09:50:15 with 8 logins/s (valid admin credentials) plus 600 redirects/s running in the same k6 script. The auth edge is CPU-heavy because password verification uses Argon2id with 64 MiB memory and 3 iterations. Gateway and links CPU stayed below their targets (about 33% and 15%), while auth hit **100% CPU** and the controller recorded **Scale up Auth 1 -> 2**. `shortener-auth-529fb2` became healthy next to `shortener-auth-29cbce`.

The graph also showed why this was not enough. With two auth workers healthy, auth pool CPU was still 68.2%, so the controller requested **Auth 2 -> 3**. GCE rejected that insert because the project already consumed its free quota. The gateway -> auth edge at the 09:52 snapshot showed **5.9 rps, p95 9,291 ms and 35.58% error rate**; the gateway edge still served about 396 rps at 5 ms p95 with 0.53% errors. This is the saturation signature of the auth bottleneck: the auth edge slows and errors while the ingress/gateway path itself stays fast.

The auth k6 run was stopped at 1m53s after the two workers were healthy and the third request was blocked. No final k6 summary was produced. The screenshot's scaling sentence read "CPU is 0%, above the 60% target" because it rendered current CPU after the load had stopped; the event row itself records the real reason, Average CPU 100.0% at or above 60% target. The self-heal rows around 09:52 were derived from transient failed insert objects while desired=3 was quota-blocked, not from real healthy-worker replacements. The controller was restarted to clear that state; the post-restart event list records **Scale down Auth 2 -> 1** at 0.1% CPU.

### Links: DB-pool-bound at default, then 1 -> 2 -> 1 after a test-only pool setting

![Links scale-up at 63.5% pool CPU](T-046-links-scale-up.png)

The links work started with a default-config baseline. Direct links requests from inside the VPC reached only 1,426.6 req/s average with 0.00% errors but **p95 latency 1.04 s** (avg 960.7 ms), while the single links VM stayed at 26-30% CPU. k6 dropped 368,258 of its offered iterations. Because the links container uses pgxpool's default `max(4, NumCPU) = 4` connections, the redirect workload was bound by database connection wait rather than CPU, and the 60% CPU autoscaler did not fire. No autoscaling event was recorded in that run.

For the links autoscale phase only, `pool_max_conns=16` was appended to `DATABASE_URL` in the links worker's `/etc/shortener/links.env` and the service was restarted. A temporary e2-medium load generator inside the VPC then drove direct links traffic (bypassing gateway so that gateway would not scale at the same time under the quota). The k6 run reached **4,343.6 req/s average**, 0.00% failed requests, avg 26.8 ms, p95 82.2 ms, with 412,659 redirects completed. A 1,100 rps manager top-up pushed the pool over the target: the snapshot shows links pool CPU peaking at **65.2%**, controller scale-up reason **63.5%**, links request rate peaking at about **5,601/s**, p95 latency peaking near **96 ms**, and the Running workers by pool chart stepping from 3 to 4. The event table recorded **Scale up Links 1 -> 2** at 10:16:52; `shortener-links-b04b72` was created and `shortener-links-c6d7fa` remained healthy.

This phase's load was sent directly to the links worker on port 8082. The HTTP edge panel and the gateway-derived top Requests/sec card therefore read zero in this window; the Prometheus links CPU/latency charts, the Running workers chart and the event table are the relevant graphs. After the load stopped, the links pool returned to 1 at 0.4% CPU (**Scale down Links 2 -> 1**), the new worker was drained and deleted, `pool_max_conns` was removed from the env file, and the links service was restarted and verified active.

## Initial mixed run and the quota blocker

A single mixed run was attempted first: 2,500 redirect/s plus 20 logins/s, 30 s ramp, 150 s hold, 20 s ramp down. k6 sent 352,359 requests at 1,724.6/s average; 0.96% failed (3,391 failed login checks out of 3,446), p95 451 ms, and 89,414 iterations were dropped. Gateway CPU reached 91.4% and auth CPU 100% at the same sample; the controller requested gateway 1 -> 2 and auth 1 -> 2. The gateway insert succeeded, but every auth insert failed with:

    code: QUOTA_EXCEEDED
    message: Quota 'CPUS_ALL_REGIONS' exceeded. Limit: 12.0 globally.
    httpErrorStatusCode: 403 (FORBIDDEN)

The baseline uses 9 CPU quota units (three e2-medium VMs + three e2-standard-2 workers) and 6 of the 8-instance limit. One more e2-standard-2 costs 2 CPU quota units, leaving no room for a second concurrent extra. GCE counts an e2-medium as 1 CPU quota unit in this project (confirmed by the usage figures). Cloud Quotas preferences for 32 global CPUs and 16 regional instances were created, but both were granted only the defaults (12 and 8) with stateDetail saying the preferred values could not be granted at this moment. The configured maxima (gateway 4, auth 3, links 4) need 25 quota units and 14 instances.

The failed auth creates produced repeated transient worker names and misleading derived self-heal markers before the controller was restarted. The 5-minute snapshot history and events were reset at that point. The mixed run is retained here as the reason the successful phases are sequential: with the current quota only one extra e2-standard-2 can exist at a time. The full evidence is in T-046-quota-and-cleanup.txt; the failed run's main observations are in T-046-graph-excerpts.txt.

## How the graphs explain the autoscaling behavior

- **CPU leads the event.** Scale-up appears after three consecutive 10 s pool CPU samples at or above the 60% target, about 30-40 s after load started. Gateway, auth and links all show the same pattern: CPU rises, the event appears, a Booting/Provisioning worker joins the Running workers step, and pool CPU divides or falls.
- **Readiness matters more than creation.** Event `durationSec` measures how long it took the replacement to become healthy: 100 s for gateway (it installs Docker and starts the local Envoy sidecar), 49 s for auth, 51 s for links. Gateway CPU stayed near 66% until the new gateway sidecar was ready, then dropped to 37%. This is why the Running workers step and the CPU drop do not happen at the same timestamp.
- **Scale-down follows the inverse path.** After load ends, CPU falls below 30% for six samples (about 60 s) and the controller waits for its cooldown, then marks the newest worker draining and deletes it after the 10 s drain. Gateway ended at 0.6% pool CPU, auth at 0.1%, links at 0.4%. All three scale-downs are visible as Running workers stepping down and a Scale down row in Pool events.
- **HTTP edges separate the layers.** On the full public path, ingress -> gateway and gateway -> links carried the same 1,499 rps while p95 stayed near 50 ms and errors were 0.00%. During auth overload the gateway -> auth edge was the only one with seconds-level p95 (9.3 s) and high error rate (35.6% at the snapshot), while the gateway edge was 5 ms and 0.53%. That isolates the bottleneck to the auth pool and shows the scale-up target. During the direct links phase the edge panel is not populated, because gateway is not on that path.
- **Logs and events are controller-derived.** The Live logs panel shows derived controller entries, not raw application logs. Events are reconstructed from consecutive controller status samples and the controller's desired counts; they explain when and why a worker was added or removed, not per-request traces.

## Findings and deferred improvements

1. **Ingress autoscaling remains deferred, as requested.** Ingress is still the fixed two e2-medium Envoy VMs. This test did not add ingress autoscaling; it is listed first in the README Deferred improvements section.
2. **GCP quota is the main blocker for the full autoscaling design.** The project's CPUS_ALL_REGIONS is 12 and INSTANCES is 8. Reaching the configured maxima or scaling all three pools at once needs a quota increase. A quota request raised through Cloud Quotas was not granted (only 12 and 8). Raise both limits in the GCP console or through support before relying on multi-pool scale-out in production.
3. **Links is DB-connection-bound at the default pool size.** Four pgxpool connections cap redirect throughput around 1.4k rps at about 1s p95 and 26-30% CPU, below the 60% CPU target. The test-only `pool_max_conns=16` was restored. Recommended: make the pool size configurable and choose it against the Neon connection budget, and consider latency/queue-based autoscaling for DB-bound services instead of CPU alone.
4. **Event derivation can misread quota-failed creates.** Failed GCE inserts briefly appeared as new names and produced self-heal rows. A future collector should distinguish a never-ready transient insert from a replacement, or annotate failed creates. This only affected the quota-blocked mixed and auth runs, not the successful scale-up/down events.
5. **Snapshot history is five minutes.** The three phases were necessarily sequential, so the live dashboard shows the current phase, not the whole test campaign. The screenshots and snapshot excerpts in this folder preserve each phase. A longer retention window or history export would make a multi-phase campaign visible in one live page.
6. **Read-only snapshot is unauthenticated.** It exposes operational metrics, VM names, IPs, and derived logs through the exact ingress path. This is documented in the README; add access control before exposing it beyond a demo.
7. **Small dashboard copy fix.** The scaling sentence used the current CPU value, so after load stopped it could say "CPU is 0%, above the target". It now omits the CPU clause when current CPU is below target. The screenshots were captured before this copy fix; the event rows and chart values are unaffected.

## Final state and cleanup

The stack is left running at the 6-VM baseline: gateway, auth and links are each desired=1 and healthy; manager and the two ingress VMs are running. The temporary load generator VM, temporary manager-to-links SSH firewall rule, temporary SSH metadata key, and temporary links `pool_max_conns` setting were removed. The controller was restarted after the auth phase. Region quota usage is back to CPUS 9/32 and INSTANCES 6/8. The GitHub Pages API_URL still points at this deployment's snapshot.

The earlier baseline cost estimate remains relevant: about $326/month before traffic for the 6-VM anycast baseline with two NLB forwarding rules. The stack is intentionally left up so the live dashboard can be viewed; run `bash infra/gcp/down.sh` when finished. A future `up.sh` gets a new anycast IP and certificate, so update the API_URL variable (or use the dashboard's `?api=` override) afterward.

## Evidence

- [T-046-gateway-k6.txt](T-046-gateway-k6.txt): full gateway k6 log, 236,638 requests, 0 failures, exit 0
- [T-046-auth-k6-partial.txt](T-046-auth-k6-partial.txt): auth k6 run stopped at 1m53s; no final summary
- [T-046-links-default-pool-k6.txt](T-046-links-default-pool-k6.txt): links at default pool, 1,426.6 rps, p95 1.04 s, exit 99 on the latency threshold
- [T-046-links-k6.txt](T-046-links-k6.txt): dedicated-loadgen links run, 412,659 requests, 4,343.6 rps avg, 0 failures
- [T-046-links-topup-k6.txt](T-046-links-topup-k6.txt): 1,100 rps top-up, 43,910 requests, exit 0
- [T-046-graph-excerpts.txt](T-046-graph-excerpts.txt): exact values read from the snapshot and screenshots
- [T-046-quota-and-cleanup.txt](T-046-quota-and-cleanup.txt): quota error, quota preferences, temporary changes, and final state
- [T-045-live-dashboard.txt](T-045-live-dashboard.txt): snapshot/CORS/Pages/Playwright verification
- Screenshots: [gateway](T-046-gateway-scale-up.png), [auth](T-046-auth-scale-up.png), [links](T-046-links-scale-up.png)
