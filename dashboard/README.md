# Shortener Fleet

A frontend-only control room for demonstrating the Shortener autoscaling setup
on a projector. It is a static React app: no backend, cloud resources, or load
test scripts live in this folder.

The default data source is a scripted three-minute mock story, clearly labelled
**Mock data** in the top bar. The app can also poll a JSON snapshot endpoint
through the same seams when one is available.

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
- **Status band**: running VMs out of the fleet maximum, the current phase
  (Healthy, Scaling, Degraded, Critical, Empty), a plain-language summary, and
  three headline metrics with 60-second sparklines: requests per second, p95
  latency, and error rate.
- **Fleet rail**: one slot per possible VM, with empty dashed slots showing the
  configured maximum (6). Filled slots show state, CPU, memory, relative load,
  and uptime. Provisioning and booting slots show progress. Clicking a slot
  selects that VM, or clicks a VM in the diagram.
- **Architecture**: React Flow diagram of visitors, the load balancer, VM
  nodes, Postgres, and the cache. Link motion and speed follow request rate.
  Healthy links use the running colour, draining links use warning, unhealthy
  links use critical, and links for provisioning or terminating VMs are dashed
  and quiet.
- **Scaling**: a step chart of running VMs against target and bounds, a CPU
  chart against the target threshold, and a selectable event table. Selecting
  an event draws a vertical marker on every chart. The event table shows time,
  action, reason, and duration to healthy. Selecting it again clears it.
- **Metrics**: CPU, memory, network, and latency as a 2 by 2 chart grid. One
  line per VM plus a dashed fleet average, shared crosshair and tooltip group,
  and a unit on every value axis. Selecting a VM filters the charts to that VM
  and hides the average. Chart updates pause while the pointer is over a chart
  so the crosshair and tooltips stay readable; updates resume when it leaves.
- **Live logs**: virtualized log table (TanStack Virtual) with columns for
  time, VM, level, and message. It filters by VM, level, and free text; rows
  expand to formatted JSON with a **Copy JSON** button. Scrolling up stops
  auto-follow and shows a **Jump to latest (N new)** button. **Pause logs**
  freezes log capture without pausing the rest of the dashboard.
- **VM detail drawer**: opens from the right for a selected VM. Shows instance
  specs, larger CPU/memory, latency, and network charts, plus that VM's recent
  logs. It is a modal dialog with focus trapping, Escape to close, and focus
  return to the opening control.
- **States**: loading skeletons, empty fleet, disconnected, reconnecting, stale,
  and paused. A stale, reconnecting, paused, or disconnected dashboard never
  presents old values as live: a banner states the condition and age, and the
  data area is dimmed. The connection pill in the top bar also changes.

### Selection model

- Clicking a fleet slot or an architecture VM selects it, filters the CPU
  scaling chart, the metrics grid, and the log table, and opens the detail
  drawer. The diagram VM nodes are clickable as well.
- Closing the drawer keeps the selection and its filter. Use the **Filtering**
  chip in the fleet, metrics, or logs area to clear it. If the VM disappears
  from the fleet, the selection clears automatically.
- Changing the time range clears a selected event. An event selection is also
  cleared when that event leaves the active window.
- The global **Pause** in the top bar freezes the snapshot shown by the whole
  dashboard. **Pause logs** is a separate capture pause for the log list only.

### Keyboard

- `F` toggles presentation mode. It is ignored while typing in a field or
  while the VM drawer is open.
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

The mock advances one step per second and keeps a rolling history buffer and
log buffer.

| Time | What happens |
| --- | --- |
| 0:00 | 2 healthy VMs, idle traffic |
| 0:18 | traffic starts ramping from 20 to 200 requests per second |
| 0:40 | CPU target exceeded; vm-03 starts provisioning, then boots and becomes healthy |
| 0:52 | desired capacity rises to 4; vm-04 starts, then becomes healthy around 1:02 |
| 1:18 | vm-03 fails health checks; vm-05 starts as its replacement while vm-03 drains |
| 1:30 | vm-05 is healthy and vm-03 terminates |
| 1:48 | demand falls; vm-05 drains and is removed |
| 1:58 | vm-04 drains and is removed; the fleet returns to 2 |
| 3:00 | story completes; idle telemetry continues |

Events are recorded with their start time and duration to healthy: two scale-up
events (10 seconds each), a replace event (12 seconds), and two scale-down
events (4 seconds each). The exact values jitter slightly by design.

### State previews

Append one of these query parameters while the mock source is active. They
always use the mock source, even if an API URL is configured.

| URL | Result |
| --- | --- |
| `?state=loading` | Permanent loading skeleton and Connecting status |
| `?state=empty` | A live snapshot with zero VMs, empty charts, and empty logs |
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
seconds with `cache: "no-store"` and an 8 second abort timeout. The endpoint must
return JSON with CORS enabled and a full `DashboardSnapshot`; the TypeScript
interfaces in `src/data/types.ts` are the source of truth. At a minimum:

    {
      "timestamp": 1766400000000,
      "vms": [
        {
          "id": "vm-01", "name": "vm-01", "slot": 0, "state": "healthy",
          "cpuPercent": 42, "memoryPercent": 58, "networkMbps": 4.2,
          "latencyMs": 48, "ipAddress": "10.42.0.12", "zone": "asia-southeast1-b",
          "specs": { "instanceType": "e2-medium", "vcpu": 2, "memoryGb": 4, "diskGb": 30 },
          "startedAt": 1766399000000
        }
      ],
      "scaling": { "minVms": 2, "maxVms": 6, "targetCpuPercent": 60, "desiredVms": 2 },
      "metrics": {
        "requestsPerSec": 20, "p95LatencyMs": 47, "errorRatePercent": 0.16,
        "avgCpuPercent": 22, "avgMemoryPercent": 58, "avgLatencyMs": 45,
        "avgNetworkMbps": 1.6
      },
      "history": [ /* points with runningVms, targetVms, average metrics and vms samples */ ],
      "events": [ /* scale-up, scale-down or replace events */ ],
      "logs": [ /* time ordered log entries with level, vmId, vmName, message, fields */ ]
    }

`timestamp` and every other timestamp are epoch milliseconds. VM states are
`provisioning | booting | healthy | unhealthy | draining | terminating`; log
levels are `debug | info | warn | error`; scaling actions are
`scale-up | scale-down | replace`. The full metric and history field lists are
documented in the interfaces. `metrics` must include all seven fields shown
above. Each `history` item also needs `avgCpuPercent`, `avgMemoryPercent`,
`avgLatencyMs`, and `avgNetworkMbps`, plus a `vms` array of samples with
`vmId`, `name`, `slot`, `cpuPercent`, `memoryPercent`, `networkMbps`, and
`latencyMs`. Events need `id`, `timestamp`, `action`, `reason`, and
`durationSec`; logs need `id`, `timestamp`, `vmId`, `vmName`, `level`,
`message`, and `fields`.

The UI keeps a rolling window of at most five minutes for charts. Keep the
`history` array ordered oldest to newest and include a sample for each VM you
want to show. Logs should be ordered oldest to newest; the client scrolls to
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
`dashboard/` and deploys `dashboard/dist` with GitHub Pages. It runs on pushes to
`master` that touch `dashboard/**` or the workflow file, and on manual
`workflow_dispatch` runs.

One-time repository setup:

1. Open **Settings → Pages** and set **Build and deployment → Source** to
   **GitHub Actions**.
2. Optionally add repository variables under **Settings → Secrets and
   variables → Actions → Variables**:
   - `API_URL`: full URL of a snapshot endpoint.
   - `DATA_SOURCE`: `api` or `mock`. Leave it blank to use the API when
     `API_URL` is set, or the mock otherwise.
3. Push to `master`, or run the workflow manually.

The workflow sets `VITE_BASE_PATH` to /<repository-name>/ so assets resolve under
the project Pages URL. The deployed site is
`https://<owner>.github.io/<repository-name>/`. Add `?state=stale` or another
preview parameter to that URL to check the degraded states. No secrets or
backend deployment are required.

## Project map

- `src/App.tsx`: state, range and selection logic, presentation mode, layout.
- `src/data/`: model types, mock story, API source, selectors, and polling hook.
- `src/charts/`: modular ECharts registration, shared options, tooltip and
  mark-line helpers.
- `src/components/`: top bar, status band, fleet rail, architecture, scaling,
  metrics, live logs, log row, VM drawer, and state views.
- `src/theme.ts`, `src/stateMeta.tsx`, `src/index.css`: colour tokens, state
  metadata, Tailwind import, component styling, responsive rules, and reduced
  motion handling.

## Accessibility and motion

- Colour is paired with text and icons. State colours were chosen for AA
  contrast on the surface colours in both themes; warning and critical are
  never the only signal.
- A skip link reaches the main content, controls are native buttons and selects,
  and focus-visible outlines use the `--focus` token.
- The drawer announces itself as a modal dialog, traps Tab, closes with Escape,
  and restores the previously focused control.
- Charts expose an accessible name and summary through `role="img"`.
- With `prefers-reduced-motion: reduce`, slot, link, edge, and progress
  animations are disabled. ECharts is always constructed with
  `animation: false`.
- Theme choice is saved in `localStorage` under `shortener-fleet-theme` and is
  applied before first paint.
