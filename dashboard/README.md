# Shortener Fleet

A frontend-only control room for demonstrating the Shortener self-hosted VM pool
setup on a projector. It is a static React app: no backend, cloud resources, or
load test scripts live in this folder.

The default data source is a scripted three-minute mock story, clearly labelled
**Mock data** in the top bar. The app can also poll a JSON snapshot endpoint
through the same seams when one is available.

The story describes three CPU-autoscaled worker pools (gateway, auth, links)
behind a dedicated Envoy load balancer VM, with a manager VM running the
controller, xDS, and Prometheus, and Neon Postgres as the external database.
There is no cache, no request-rate autoscaler, and no Docker Compose production
path in the story.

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
- **Status band**: running worker VMs out of the combined pool maximum (11),
  the current system phase (Healthy, Scaling, Self-healing, Critical, Empty),
  the policy note (target 60% CPU, scale-in below 30%, e2-small workers), a
  plain-language summary, and four headline metrics with 60-second sparklines:
  requests per second, peak pool CPU, p95 latency, and error rate. Worker VMs
  exclude the fixed Envoy LB and manager VMs.
- **Service pools**: one lane per service. Gateway is 1 to 4 workers, auth is 1
  to 3, links is 1 to 4; every worker is an e2-small VM and runs one service.
  Each lane shows running workers out of its max, desired count, the pool CPU
  average across healthy workers against the 60% target, plus 30% scale-in and
  60% target ticks on the meter. Pool phase is Healthy, Scaling up, Scaling
  down, Self-healing, Critical, or Empty. Worker cards show state, CPU, memory,
  uptime, and a 60% CPU tick. Dashed open slots show remaining capacity.
  Clicking a worker card selects it.
- **Architecture**: a React Flow topology of visitors, the dedicated Envoy LB
  VM on e2-micro (public 443 TLS with 80 to 443 redirect, private :10000,
  admin :9901), the
  gateway, auth, and links pools, the manager VM on e2-medium (controller, xDS :18000,
  Prometheus, Grafana, Alertmanager), and Neon Postgres (external, TLS). Auth
  and links connect to Neon; gateway reaches them through the LB private
  listener, not directly. Solid animated edges are traffic, with speed tied to
  that pool's request rate. Dashed quiet edges are control relationships: xDS
  from manager to LB, plus controller lifecycle and Prometheus scraping of the
  pools. Prometheus discovers worker targets with HTTP SD and scrapes
  `/metrics`; it reads Envoy admin `/stats/prometheus` on :9901. A pool with
  no healthy workers turns its traffic edges red. Pool nodes show live worker
  counts and CPU but are not clickable; workers are selected from the pool
  cards. The diagram is not draggable or zoomable, so it stays framed.
- **Scaling**: a chart of pool CPU against the 60% scale-up target and 30%
  scale-in threshold; a step chart of running workers per pool; and a selectable
  event table with time, pool, action, reason, and duration to healthy. The
  event actions are Scale up, Scale down, and Self-heal. Selecting an event
  draws a vertical marker on every chart; selecting it again clears it.
  Selecting a worker replaces the pool CPU series with that worker's CPU line.
- **Metrics**: CPU, memory, network, and latency as a 2 by 2 chart grid. By
  default the coloured lines are pool averages of healthy workers; the dashed
  line is the average across all healthy workers. Selecting a worker shows only
  that worker's samples from `/metrics`. Charts share a crosshair and tooltip
  group, show a unit on every value axis, and pause updates while the pointer is
  over a chart so tooltips stay readable.
- **Live logs**: virtualized log table (TanStack Virtual) with columns for time,
  source, level, and message. Sources include workers, the controller, and
  envoy-lb. It filters by worker, level, and free text; rows expand to formatted
  JSON with a **Copy JSON** button. Scrolling up stops auto-follow and shows a
  **Jump to latest (N new)** button. **Pause logs** freezes log capture without
  pausing the rest of the dashboard.
- **Worker detail drawer**: opens from the right for a selected worker. Shows
  its service pool, e2-small specs, zone, private IP, uptime, and the Prometheus
  source note, larger CPU/memory, latency, and network charts with target and
  scale-in markers, plus that worker's recent logs (including controller and LB
  entries about it). It is a modal dialog with focus trapping, Escape to close,
  and focus return to the opening control.
- **States**: loading skeletons, empty pools, disconnected, reconnecting, stale,
  and paused. A stale, reconnecting, paused, or disconnected dashboard never
  presents old values as live: a banner states the condition and age, and the
  data area is dimmed. The connection pill in the top bar also changes.

### Selection model

- Clicking a worker card selects it, filters the CPU scaling chart, the metrics
  grid, and the log table, and opens the detail drawer. The per-table worker
  select in **Live logs** also sets the worker filter without opening the drawer.
- Closing the drawer keeps the selection and its filter. Clear it with the
  **Filtering** chip in the service pools or metrics area, or choose **All
  workers** in the Live logs dropdown. If the worker disappears from the
  snapshot, the selection clears automatically.
- Changing the time range clears a selected event. An event selection is also
  cleared when that event leaves the active window.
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
| 0:00 | One worker per pool: gateway-01, auth-01, links-01 (3 of 11). Idle traffic |
| 0:18 | Traffic ramps from about 24 to 180 requests per second |
| ~0:39 | Gateway CPU crosses 60%; controller creates gateway-02, which becomes healthy about 7 seconds later |
| ~0:42 | Links CPU crosses 60%; controller creates links-02 |
| ~0:58 | Auth CPU crosses 60% near the traffic peak; controller creates auth-02 |
| ~1:21 | links-02 fails health checks; Envoy ejects it and the controller starts links-03; links-02 remains draining while the replacement provisions and boots |
| ~1:28 | links-03 becomes healthy; the self-heal event is recorded; links-02 terminates and is deleted about 2 seconds later |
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

### State previews

Append one of these query parameters while the mock source is active. They
always use the mock source, even if an API URL is configured.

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

A `?state=` preview takes precedence over these settings.

## Snapshot API contract

The API seam is `src/data/api.ts`. The app polls `GET <VITE_API_URL>` every 2
seconds with `cache: "no-store"` and an 8 second abort timeout. The endpoint
must return JSON with CORS enabled and a full `DashboardSnapshot`; the
TypeScript interfaces in `src/data/types.ts` are the source of truth. At a
minimum:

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
          "specs": { "instanceType": "e2-small", "vcpu": 2, "memoryGb": 2, "diskGb": 20 },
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
          ]
        }
      ],
      "events": [
        {
          "id": "evt-4", "timestamp": 1766400000000, "service": "links",
          "action": "self-heal", "reason": "Links health check failed; replaced by links-03",
          "durationSec": 7, "vmName": "links-02", "replacement": "links-03"
        }
      ],
      "logs": [
        {
          "id": "log-1", "timestamp": 1766400000000, "vmId": "links-02",
          "vmName": "envoy-lb", "level": "warn",
          "message": "links-02 ejected from links pool after /readyz failure",
          "fields": { "source": "envoy-lb", "cluster": "links", "probe": "/readyz" }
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
`name`, `service`, `slot`, and the four metrics). Events need `id`,
`timestamp`, `service`, `action`, `reason`, and `durationSec`; scale events
may also include `vmName`, `fromVms`, and `toVms`; self-heal events include
`vmName` and `replacement`. Logs need `id`, `timestamp`, `vmId` (nullable),
`vmName`, `level`, `message`, and `fields`. For controller or Envoy log lines
that concern a specific worker, set `vmId` to that worker so the worker filter
and drawer include the line; the source stays `controller` or `envoy-lb`. To
include the fixed LB and manager in the worker count, that is out of scope: the
status band and history count only `vms` entries.

The old `scaling` object, single-fleet history fields (`runningVms`,
`targetVms`, fleet averages), `replace` action, and cache node are gone. The
snapshot guard in `src/data/api.ts` requires `pools`, `vms`, `history`,
`events`, `logs`, and `metrics`, and checks that every pool has a service and
maximum.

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
preview parameter to that URL to check the degraded states. No secrets or
backend deployment are required.

## Project map

- `src/App.tsx`: state, range and selection logic, presentation mode, layout.
- `src/data/`: model types, service metadata, mock controller story, API
  source, selectors, and polling hook.
- `src/charts/`: modular ECharts registration, shared options, tooltip and
  mark-line helpers.
- `src/components/`: top bar, status band, service pools, architecture,
  scaling, metrics, live logs, log row, worker drawer, and state views.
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
  architecture diagram is an illustrative topology; the same facts (LB, manager,
  pools, Neon) are in the surrounding labels and README.
- With `prefers-reduced-motion: reduce`, slot, link, edge, pool meter, and
  progress animations are disabled. ECharts is always constructed with
  `animation: false`.
- Theme choice is saved in `localStorage` under `shortener-fleet-theme` and is
  applied before first paint.
