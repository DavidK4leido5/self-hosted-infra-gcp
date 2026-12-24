# Shortener Fleet

A frontend-only control room for demonstrating the Shortener anycast VM pool
setup on a projector. It is a static React app: no backend, cloud resources, or
load test scripts live in this folder.

The default data source is a scripted three-minute mock story, clearly labelled
**Mock data** in the top bar. The app can also poll a JSON snapshot endpoint
through the same seams when one is available, including an `?api=` query
override for pointing the static build at the current live endpoint.

The story describes the agreed anycast architecture:

- A managed GCP regional external passthrough Network Load Balancer (anycast
  frontend, not a VM) forwards TCP 80/443 to a fixed two-VM Envoy ingress pool.
- The ingress pair runs on e2-medium VMs in asia-southeast1-b and
  asia-southeast1-c. It terminates TLS and sends public traffic only to the
  gateway pool.
- Gateway (1–4), auth (1–3), and links (1–4) workers are e2-standard-2 VMs.
  Each gateway VM runs a local Envoy sidecar on 127.0.0.1:10000 that calls auth
  and links directly over the VPC. There is no internal LB listener and no
  hairpin: requests never return through ingress.
- The manager VM is e2-medium and hosts the controller, xDS :18000, Prometheus,
  Grafana, and Alertmanager. Neon Postgres is the external database.
- The ingress pair and manager are fixed infrastructure and are not counted in
  the 11-worker fleet total.

## Optional auth (reduced topology)

The dashboard supports both topologies. The current reduced showcase snapshot
contains only gateway and links, so at baseline it shows 2 of 8 workers and
omits the auth pool lane, cards, legends, charts, and the `Gateway -> Auth`
edge; the architecture diagram drops to 7 nodes. Snapshots containing all three
pools keep the full 3-pool view (gateway, auth, and links; 2 of 11 at baseline),
and the built-in mock story remains the full three-pool story.

Stack: React 19, TypeScript, Vite, Tailwind CSS v4, ECharts, React Flow,
TanStack Virtual, IBM Plex Sans and Mono via Fontsource, and lucide icons.

## Run locally

    cd dashboard
    npm install
    npm run dev

Open the printed URL (usually http://localhost:5173). Build and preview the
static bundle with:

    npm run build
    npm run preview

`npm run build` runs `tsc --noEmit` before bundling. Node 22 is used in CI.

## What is on screen

The desktop layout is meant for a 1440px-wide projector or monitor.

- **Top bar**: source label, connection state, time range, pause, theme, and
  presentation mode. The source chip reads **Mock data** while the mock is in
  use. The range buttons set a 1, 3, or 5 minute window.
- **Status band**: running worker VMs out of the combined worker maximum (11,
  or 8 when auth is absent),
  the current system phase (Healthy, Scaling, Self-healing, Critical, Empty),
  the policy note (target 60% CPU, scale-in below 30%, e2-standard-2 workers,
  plus 3 fixed infrastructure VMs), a plain-language summary, and four headline
  metrics with 60-second sparklines: requests per second, peak pool CPU, p95
  latency, and error rate. Worker VMs exclude the fixed ingress pair and
  manager.
- **Service pools**: one lane per service present in the snapshot. In the full
  topology gateway is 1 to 4 workers, auth is 1 to 3, and links is 1 to 4; the
  reduced topology shows gateway and links only. Every worker is an e2-standard-2 VM (2 vCPU, 8 GB,
  20 GB disk) and runs one service. Each lane shows running workers out of its
  max, desired count, the pool CPU average across healthy workers against the
  60% target, plus 30% scale-in and 60% target ticks on the meter. Pool phase is
  Healthy, Scaling up, Scaling down, Self-healing, Critical, or Empty. Worker
  cards show state, CPU, memory, uptime, and a 60% CPU tick. Dashed open slots
  show remaining capacity. A fixed-infrastructure strip above the lanes names
  ingress-1 (e2-medium, asia-southeast1-b), ingress-2 (e2-medium,
  asia-southeast1-c), and manager (e2-medium) and states that they are not in
  the worker count. Gateway lane copy marks the local sidecar. Clicking a worker
  card selects it.
- **Architecture**: a React Flow topology of:
  - Visitors → **GCP Anycast NLB** (managed regional external passthrough; TCP
    80/443; no VM frontend).
  - **Ingress Envoy pool** (2 fixed e2-medium VMs across zones b and c; private
    only; Envoy TLS :443, :80 redirect, admin :9901; xDS client for gateway
    endpoints only).
  - **Gateway pool** (1–4 e2-standard-2 workers; each has a local Envoy sidecar
    on 127.0.0.1:10000, admin :9902, used for readiness).
  - **Auth pool** (1–3) and **Links pool** (1–4), reached directly from gateway
    sidecars over the VPC. Both connect to **Neon Postgres** (external, TLS).
  - **Manager VM** (e2-medium; controller, xDS :18000, Prometheus, Grafana,
    Alertmanager), with dashed control and scrape relationships to the ingress
    pair, gateway sidecars, and worker pools.

  Solid animated edges are traffic, with speed tied to the request rate. The
  gateway-to-auth and gateway-to-links edges are the direct sidecar path and
  never pass through ingress. Dashed quiet edges are manager xDS and Prometheus
  scraping: ingress receives gateway endpoints only, gateway sidecars receive
  auth and links endpoints only, and Prometheus scrapes worker `/metrics` via
  HTTP SD plus both ingress admins on :9901. A pool with no healthy workers
  turns its traffic edges red. The diagram is not draggable, zoomable, or
  clickable; workers are selected from the pool cards. A note under the diagram
  repeats the direct-path and control/scrape rules.
- **Scaling**: a chart of pool CPU against the 60% scale-up target and 30%
  scale-in threshold; a step chart of running workers per pool; and a selectable
  event table with time, pool, action, reason, and duration to healthy. The
  event actions are Scale up, Scale down, and Self-heal. Selecting an event
  draws a vertical marker on every chart; selecting it again clears it.
  Selecting a worker replaces the pool CPU series with that worker's CPU line.
- **Inter-service HTTP**: a full-width panel between Scaling and Metrics with
  three current edge cards and two line charts. The edges are Ingress → Gateway,
  Gateway → Auth, and Gateway → Links. Each card shows the current
  requests/sec, p95 latency, and error rate from the latest history sample,
  coloured by the destination pool and labelled with its route. The charts show
  requests/sec and p95 latency by edge over the selected window, with explicit
  units, a shared crosshair, and selected-event markers. The panel reads
  `history[].httpEdges`; if a snapshot omits that optional field it shows an
  empty state instead of inventing values. Worker selection does not filter
  this edge-level panel.
- **Metrics**: CPU, memory, network, and latency as a 2 by 2 chart grid. By
  default the coloured lines are pool averages of healthy workers; the dashed
  line is the average across all healthy workers. Selecting a worker shows only
  that worker's samples from `/metrics`. Charts share a crosshair and tooltip
  group, show a unit on every value axis, and pause updates while the pointer is
  over a chart so tooltips stay readable. Ingress admin metrics are scraped by
  Prometheus for Envoy alerting and are not part of this worker telemetry grid.
- **Live logs**: virtualized log table (TanStack Virtual) with columns for time,
  source, level, and message. Sources include workers, controller, ingress-1,
  ingress-2, sidecar, and the mock gcp-nlb infrastructure event. It filters by
  worker, level, and free text; rows expand to formatted JSON with a **Copy
  JSON** button. Scrolling up stops auto-follow and shows a **Jump to latest (N
  new)** button. **Pause logs** freezes log capture without pausing the rest of
  the dashboard.
- **Worker detail drawer**: opens from the right for a selected worker. Shows
  its service pool, e2-standard-2 specs, zone, private IP, uptime, a Sidecar row
  for gateway workers, and a Prometheus source note that also explains gateway
  sidecar readiness or the direct auth/links path. It includes larger CPU/memory,
  latency, and network charts with target and scale-in markers, plus that
  worker's recent logs (including relevant controller, ingress, and sidecar
  entries). It is a modal dialog with focus trapping, Escape to close, and focus
  return to the opening control.
- **States**: loading skeletons, empty pools, disconnected, reconnecting, stale,
  and paused. A stale, reconnecting, paused, or disconnected dashboard never
  presents old values as live: a banner states the condition and age, and the
  data area is dimmed. The connection pill in the top bar also changes.

### Selection model

- Clicking a worker card selects it, filters the CPU scaling chart, the metrics
  grid, and the log table, and opens the detail drawer. The worker select in
  **Live logs** also sets the worker filter without opening the drawer.
- Closing the drawer keeps the selection and its filter. Clear it with the
  **Filtering** chip in the service pools or metrics area, or choose **All
  workers** in the Live logs dropdown. If the worker disappears from the
  snapshot, the selection clears automatically.
- Selecting an event marks the scaling, metrics, and inter-service HTTP time
  charts. Changing the time range clears a selected event; an event selection is
  also cleared when that event leaves the active window.
- Worker selection filters the CPU scaling chart, the metrics grid, and the log
  table. It does not filter the edge-level inter-service HTTP panel.
- The global **Pause** in the top bar freezes the snapshot shown by the whole
  dashboard. **Pause logs** is a separate capture pause for the log list only.

### Keyboard

- `F` toggles presentation mode. It is ignored while typing in a field or while
  the worker drawer is open.
- `Esc` closes the drawer, or leaves presentation mode when no drawer is open.
- `Tab` moves through controls; focus rings use the theme focus colour.
- Pressing Enter or Space on a log summary expands or collapses its JSON.

## Presentation mode

Press `F` or use **Present**. Presentation mode enlarges the type scale by
raising the CSS font-size variables, hides editing controls (range, pause,
search, filters, replay) while keeping the source chip, connection pill, and exit
button visible, and hides the footer. The mock label remains visible. Press
`F` or `Esc` to return.

## Mock story

The mock advances one step per second and keeps a rolling history buffer and log
buffer. It is deterministic. CPU per worker is a scripted function of the mock
request rate and service traffic share, plus small fixed waves; it is not a
real autoscaler.

Policy shown by the mock controller:

- Pool CPU is the mean CPU of healthy workers. Provisioning, booting, unhealthy,
  draining, and terminating workers are excluded from the average.
- Scale up when pool CPU is above 60% for 3 consecutive ticks, below the pool
  max, and the 15 second cooldown has elapsed.
- Scale down when pool CPU is below 30% for 8 consecutive ticks, above the pool
  min with more than one healthy worker, and the cooldown has elapsed.
- The gap between 30% and 60% is the hysteresis band. It prevents flapping.
- Auto decisions pause for a pool while its worker is being replaced, so a
  failure is handled by self-heal rather than mistaken for extra load.

| Time | What happens |
| --- | --- |
| 0:00 | One worker per pool: gateway-01, auth-01, links-01 (3 of 11). Fixed ingress-1 and ingress-2 are already running. Idle traffic |
| 0:18 | Traffic ramps from about 24 to 180 requests per second |
| ~0:39 | Gateway CPU crosses 60%; controller creates gateway-02 with its local sidecar, which passes `/readyz` about 7 seconds later |
| ~0:42 | Links CPU crosses 60%; controller creates links-02 |
| ~0:58 | Auth CPU crosses 60% near the traffic peak; controller creates auth-02 |
| ~1:21 | links-02 fails health checks; gateway sidecars eject it and the controller starts links-03. links-02 remains draining while the replacement provisions and boots. Ingress is not involved |
| ~1:28 | links-03 becomes healthy, the sidecars add its endpoint, and the self-heal event is recorded; links-02 terminates and is deleted about 2 seconds later |
| ~1:44 | Traffic starts ramping down from the peak |
| ~2:03 to ~2:15 | Auth-02, links-03, then gateway-02 drain and are removed as CPU stays below 30%. The scale-down events are recorded 4 seconds after each drain starts, by about 2:15 |
| 3:00 | Story completes; idle telemetry continues |

Events are recorded with their start time and duration to healthy: three
scale-up events (7 seconds each), one self-heal event (7 seconds, replacing
links-02 with links-03), and three scale-down events (4 seconds each). The
timeline above matches a normal run; timings can shift by a tick where the fixed
CPU waves cross a threshold. Mock CPU is based on public request rate divided
by each pool's healthy worker count: gateway sees all public requests, links
sees the redirect share (0.86), and auth sees the session share (0.30). Errors
and p95 latency spike briefly while links-02 is replaced.

Every mock history point also carries `httpEdges` for the inter-service HTTP
panel:

- `ingress-gateway`: all public requests per second forwarded by ingress to
  gateway; its p95 mirrors the end-to-end request p95 and its error rate includes
  the gateway 5xx effect of the links incident.
- `gateway-auth`: the auth traffic share (0.30 of public RPS), an auth-side p95,
  and a low background error rate with no self-heal spike.
- `gateway-links`: the links traffic share (0.86 of public RPS), a links-side
  p95, and the largest error-rate spike while links-02 is being replaced.

These mock edge values are scripted for the demo. The live controller derives
the real series from gateway service HTTP metrics and gateway upstream metrics,
as described in the snapshot contract below.

The mock log stream follows the topology:

- Startup records the managed anycast frontend, the ingress pair starting with
  TLS :443 and :80 redirect, controller xDS scopes (`shortener-ingress` for
  gateway endpoints, `shortener-gateway-sidecar` for auth and links), and the
  Prometheus scrape targets (worker `/metrics` via HTTP SD, both ingress admins
  on :9901).
- A gateway worker scale-up pushes its endpoint to the ingress Envoy pair only;
  a new gateway sidecar reports ready on 127.0.0.1:10000 and its readiness is
  part of gateway `/readyz`.
- An auth or links worker change pushes only to the gateway sidecar xDS node.
  Ingress endpoint lists are unchanged.
- The links-02 failure is detected through the local gateway sidecar path, not
  through ingress. Sidecar logs show links-02 being ejected and later links-03
  being added; no ingress pool traffic is redirected for auth or links.
- Gateway scale-down updates the ingress gateway endpoint list. Auth and links
  scale-down update the gateway sidecar endpoint lists. Request logs and 502
  errors still show the brief links disruption.

One log row's source can be `controller`, `ingress-1`, `ingress-2`,
`sidecar`, `gcp-nlb`, or a worker name. In the mock, `gcp-nlb` is an
infrastructure event line; the managed load balancer itself is not an
application log source.

### State previews

Append one of these query parameters while the mock source is active. They
always use the mock source, even if `?api=` or an API URL is configured.

| URL | Result |
| --- | --- |
| `?state=loading` | Permanent loading skeleton and Connecting status |
| `?state=empty` | A live snapshot with zero workers, empty charts, and empty logs |
| `?state=disconnected` | No snapshot and a disconnected fallback with a reload action |
| `?state=reconnecting` | One snapshot, then a reconnecting banner over dimmed data |
| `?state=stale` | One snapshot, then the stale banner after the 5 second stale threshold |

The live state can also be paused from the top bar. These previews are useful on
a projector to show how the dashboard degrades without stopping anything.

## Configuration

Create a `.env.local` in `dashboard/` for local overrides. All three variables
are build-time values.

| Variable | Purpose |
| --- | --- |
| `VITE_DATA_SOURCE` | `mock` forces the scripted source; `api` forces the snapshot API (requires `VITE_API_URL`); blank chooses the API when `VITE_API_URL` is set, otherwise mock |
| `VITE_API_URL` | Full URL polled for dashboard snapshots |
| `VITE_BASE_PATH` | Public base path for built assets; defaults to `/` and is set by the Pages workflow |

A `?state=` preview takes precedence over these settings and over `?api=`.

### Live snapshot override

`createDefaultSource()` also reads `?api=<absolute http/https URL>` from the
query string. When present and no `?state=` preview is active, the app uses that
URL as the live API source and ignores `VITE_DATA_SOURCE` / `VITE_API_URL` for
that load. This lets the static GitHub Pages bundle point at the current live
snapshot without a rebuild:

    https://<owner>.github.io/<repo>/?api=https%3A%2F%2F<anycast-domain>%2Fdashboard%2Fsnapshot

Only absolute `http:` or `https:` URLs are accepted. Relative, malformed, or
other-scheme values are ignored and fall through to the env configuration and
then the mock. URL-encode the endpoint if it contains query characters. Precedence
is: `?state=` preview, then valid `?api=`, then `VITE_DATA_SOURCE` /
`VITE_API_URL`, then mock.

The controller serves the read-only live snapshot at `GET /dashboard/snapshot`.
The ingress Envoy pair exposes exactly that path to the manager's :8080 API
through its `dashboard_api` cluster. It is the only non-gateway path on the
public ingress and is dashboard telemetry, not application traffic. The
endpoint returns `Access-Control-Allow-Origin: *`, `Cache-Control: no-store`,
and JSON, so the Pages origin can poll it. In a normal deployment the URL uses
the anycast HTTPS domain. The live API emits the `httpEdges` series described
below in every history point.

## Snapshot API contract

The API seam is `src/data/api.ts`. The app polls the selected URL
(`?api=`, or `VITE_API_URL`) every 2 seconds with `cache: "no-store"` and an
8 second abort timeout. The endpoint must return JSON with CORS enabled and a
full `DashboardSnapshot`; the TypeScript interfaces in `src/data/types.ts` are
the source of truth. At a minimum:

    {
      "timestamp": 1766400000000,
      "pools": [
        {
          "service": "gateway", "minVms": 1, "maxVms": 4, "desiredVms": 2,
          "cpuPercent": 57.2, "targetCpuPercent": 60,
          "scaleDownCpuPercent": 30, "requestsPerSec": 180
        },
        { "service": "auth", "minVms": 1, "maxVms": 3, "desiredVms": 2, "cpuPercent": 38.1, "targetCpuPercent": 60, "scaleDownCpuPercent": 30, "requestsPerSec": 54 },
        { "service": "links", "minVms": 1, "maxVms": 4, "desiredVms": 2, "cpuPercent": 52.0, "targetCpuPercent": 60, "scaleDownCpuPercent": 30, "requestsPerSec": 154.8 }
      ],
      "vms": [
        {
          "id": "gateway-01", "name": "gateway-01", "service": "gateway",
          "slot": 0, "state": "healthy", "cpuPercent": 57.9,
          "memoryPercent": 52.1, "networkMbps": 3.2, "latencyMs": 36.4,
          "ipAddress": "10.42.1.12", "zone": "asia-southeast1-b",
          "specs": { "instanceType": "e2-standard-2", "vcpu": 2, "memoryGb": 8, "diskGb": 20 },
          "startedAt": 1766399000000
        }
      ],
      "metrics": {
        "requestsPerSec": 180, "p95LatencyMs": 53, "errorRatePercent": 0.12,
        "peakPoolCpuPercent": 57.2, "avgCpuPercent": 49.1,
        "avgMemoryPercent": 49.8, "avgLatencyMs": 32.6, "avgNetworkMbps": 2.4
      },
      "history": [
        {
          "timestamp": 1766399999000, "requestsPerSec": 180,
          "p95LatencyMs": 53, "errorRatePercent": 0.12, "peakPoolCpuPercent": 57.2,
          "pools": [
            { "service": "gateway", "runningVms": 2, "healthyVms": 2, "desiredVms": 2, "cpuPercent": 57.2, "memoryPercent": 52.1, "networkMbps": 3.2, "latencyMs": 36.4, "requestsPerSec": 180 }
          ],
          "vms": [
            { "vmId": "gateway-01", "name": "gateway-01", "service": "gateway", "slot": 0, "cpuPercent": 57.9, "memoryPercent": 52.1, "networkMbps": 3.2, "latencyMs": 36.4 }
          ],
          "httpEdges": [
            { "edge": "ingress-gateway", "requestsPerSec": 180, "p95LatencyMs": 53, "errorRatePercent": 0.18 },
            { "edge": "gateway-auth", "requestsPerSec": 54, "p95LatencyMs": 41, "errorRatePercent": 0.05 },
            { "edge": "gateway-links", "requestsPerSec": 154.8, "p95LatencyMs": 47, "errorRatePercent": 0.14 }
          ]
        }
      ],
      "events": [
        {
          "id": "evt-4", "timestamp": 1766400000000, "service": "links",
          "action": "self-heal",
          "reason": "Gateway sidecar health check failed on links-02; replaced by links-03",
          "durationSec": 7, "vmName": "links-02", "replacement": "links-03"
        }
      ],
      "logs": [
        {
          "id": "log-1", "timestamp": 1766400000000, "vmId": "links-02",
          "vmName": "sidecar", "level": "warn",
          "message": "Ejected links-02 from local links endpoints after /readyz failure",
          "fields": {
            "source": "sidecar", "component": "envoy-sidecar",
            "xds_node": "shortener-gateway-sidecar",
            "listener": "127.0.0.1:10000", "direct_path": true
          }
        }
      ]
    }

`timestamp` and every other timestamp are epoch milliseconds. Worker states are
`provisioning | booting | healthy | unhealthy | draining | terminating`; log
levels are `debug | info | warn | error`; scaling actions are
`scale-up | scale-down | self-heal`. A worker may carry an optional
`reason: "scale-down" | "self-heal"` while draining or terminating. The full
field lists are documented in the interfaces. `metrics` must include all eight
fields shown above. Each `history` point also needs `pools` (one entry per
service with `runningVms`, `healthyVms`, `desiredVms`, `requestsPerSec`, and
the four metric averages) and `vms` (a sample per healthy worker with `vmId`,
`name`, `service`, `slot`, and the four metrics).

Each `history` point may also carry `httpEdges`, an array of inter-service HTTP
samples with the exact shape shown above: `edge` is one of
`ingress-gateway`, `gateway-auth`, or `gateway-links`; `requestsPerSec` is
requests per second; `p95LatencyMs` is milliseconds; `errorRatePercent` is a
percentage. The live API emits all three edges, in that order, in every history
point. Edge semantics come from the gateway's observed HTTP metrics:

- `ingress-gateway`: gateway service HTTP metrics (requests reaching gateway
  from ingress).
- `gateway-auth`: gateway upstream calls to auth, observed by gateway sidecars.
- `gateway-links`: gateway upstream calls to links, observed by gateway sidecars.

The field is optional for backward compatibility: a snapshot without
`httpEdges` is accepted and the Inter-service HTTP panel shows an empty state.
When present, every entry must have a known edge and finite numeric
`requestsPerSec`, `p95LatencyMs`, and `errorRatePercent`. The panel uses the
latest available sample per edge for current values and the selected time
window for its two charts; samples missing for an edge simply leave that edge
out of the charts.

Events need `id`,
`timestamp`, `service`, `action`, `reason`, and `durationSec`; scale events
may also include `vmName`, `fromVms`, and `toVms`; self-heal events include
`vmName` and `replacement`. Logs need `id`, `timestamp`, `vmId` (nullable),
`vmName`, `level`, `message`, and `fields`. `vmName` is the source label
(`controller`, `ingress-1`, `ingress-2`, `sidecar`, `gcp-nlb`, or a worker
name). For controller, ingress, or sidecar log lines that concern a specific
worker, set `vmId` to that worker so the worker filter and drawer include the
line; the source stays unchanged.

The snapshot describes the autoscaled worker fleet only. The managed anycast
NLB, the fixed two-VM ingress Envoy pool, and the manager VM are not part of
`vms` or `pools`, are not included in the 11-worker total, and have no schema
fields in this contract. Their names, machine types, ports, xDS scopes, and
Prometheus targets are fixed UI topology, documented above. A snapshot endpoint
should keep auth/links sessions in Neon Postgres outside this contract, and
should not add the retired single Edge LB VM, the LB private listener, or a
hairpin internal route.

The old `scaling` object, single-fleet history fields (`runningVms`,
`targetVms`, fleet averages), `replace` action, cache node, and single
Envoy-LB design are gone. The snapshot guard in `src/data/api.ts` requires
`pools`, `vms`, `history`, `events`, `logs`, and `metrics`, and checks that
every pool has a service and maximum. It also validates `httpEdges` when
present (array of known edges with finite numeric metrics) and accepts history
points where the field is absent.

The UI keeps a rolling window of at most five minutes for charts. Keep the
`history` array ordered oldest to newest and include a sample for each worker
you want to show. Logs should be ordered oldest to newest; the client scrolls to
the latest entry unless the user has scrolled up.

Connection behaviour:

- A snapshot is live while a new one arrives within 5 seconds.
- A failed request shows **Reconnecting**. Three consecutive failures show
  **Disconnected**; the client continues polling so it can recover without a
  reload when the source comes back.
- A successful response resets the failure count and returns to **Live**.
- A pause freezes the displayed snapshot and shows the paused banner with a
  resume action.

The API is read-only and unauthenticated. Serving it over HTTPS avoids mixed
content on GitHub Pages.

## GitHub Pages

The workflow at `.github/workflows/dashboard-pages.yml` builds the app in
`dashboard/` and deploys `dashboard/dist` with GitHub Pages. It runs on pushes
to `main` that touch `dashboard/**` or the workflow file, and on manual
`workflow_dispatch` runs.

One-time repository setup:

1. Open **Settings → Pages** and set **Build and deployment → Source** to
   **GitHub Actions**.
2. Optionally add repository variables under **Settings → Secrets and
   variables → Actions → Variables**:
   - `API_URL`: full URL of a snapshot endpoint.
   - `DATA_SOURCE`: `api` or `mock`. Leave it blank to use the API when
     `API_URL` is set, or the mock otherwise.
3. Push to `main`, or run the workflow manually.

The workflow sets `VITE_BASE_PATH` to /<repository-name>/ so assets resolve under
the project Pages URL. The deployed site is
`https://<owner>.github.io/<repository-name>/`. Add `?state=stale` or another
preview parameter to that URL to check the degraded states, or add
`?api=https%3A%2F%2F<anycast-domain>%2Fdashboard%2Fsnapshot` to point the static
site at the live snapshot without rebuilding. No secrets or backend deployment
are required.

## Project map

- `src/App.tsx`: state, range and selection logic, presentation mode, layout.
- `src/data/`: model types, service metadata and fixed topology constants,
  mock controller story, API source, selectors, and polling hook.
- `src/charts/`: modular ECharts registration, shared options, tooltip and
  mark-line helpers.
- `src/components/`: top bar, status band, service pools, architecture,
  scaling, inter-service HTTP, metrics, live logs, log row, worker drawer, and
  state views.
- `src/theme.ts`, `src/stateMeta.tsx`, `src/index.css`: colour tokens, state and
  service metadata, Tailwind import, component styling, responsive rules, and
  reduced motion handling.

## Accessibility and motion

- Colour is paired with text and icons. State colours were chosen for AA
  contrast on the surface colours in both themes; warning and critical are never
  the only signal. Pool identity also appears as a text label; series are never
  distinguished by colour alone, and chart tooltips name the series.
- A skip link reaches the main content, controls are native buttons and selects,
  and focus-visible outlines use the `--focus` token. Worker cards are buttons
  with pressed state; pool phase and meter have text or accessible labels.
- The drawer announces itself as a modal dialog, traps Tab, closes with Escape,
  and restores the previously focused control.
- Charts expose an accessible name and summary through `role="img"`. The
  inter-service HTTP panel names every edge and unit in its card labels, chart
  titles, and chart names; edge colours are paired with text. The architecture
  diagram is an illustrative topology; the same facts (managed NLB, fixed
  ingress pair, gateway sidecars, direct auth/links path, manager xDS and scrape
  scopes, Neon) are in the surrounding labels, notes, and this README.
- With `prefers-reduced-motion: reduce`, slot, link, edge, pool meter, and
  progress animations are disabled. ECharts is always constructed with
  `animation: false`.
- Theme choice is saved in `localStorage` under `shortener-fleet-theme` and is
  applied before first paint.
