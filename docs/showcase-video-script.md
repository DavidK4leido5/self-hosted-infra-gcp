# Shortener Fleet on GCP: Showcase Video Script

A four-part walkthrough of the build, the infrastructure decisions, and the tests.

**Format:** four parts, 41 voiceover blocks. Full read at a relaxed pace is about 12 to 13 minutes, including pauses. Two blocks are marked optional; dropping both gives a tighter cut.

**Recording build:** the live GCP topology is the five-VM gateway + links build (manager, two ingress Envoys, one gateway, one links worker). Auth is intentionally absent and gets its own episode. All Part 4 test numbers come from the earlier full three-pool runs in T-046, T-047, and T-048; say that in 4.1 so the footage and the live build don't get confused.

**Voice direction:** Talk like you're walking a teammate through your screen after you just finished the build. Use contractions. Let the numbers land, and don't announce them like a press release. A small pause after a number or a reveal is better than a dramatic buildup. When in doubt, sound more like yourself and less like a narrator.

**Sentence rule:** every **VO** block is one to three complete sentences. Record one block per shot; if you need to shorten the cut, drop a whole block rather than cutting a sentence in half.

**Pronunciation:** GCP is G-C-P, Envoy is EN-voy, e2 is E-two, xDS is ex-D-S, and Argon2id is AR-gon-two-eye-dee.

---

## Part 1: Intro to GCP

**Title card:** Part 1: Intro to GCP

### 1.1 Opening

**Visual:** GCP Console on the project home. Slow pan across the region and VM list, then cut to a title card.

**VO:** Okay, let's start with the cloud, because most of what we built only makes sense once you know what GCP is doing for us. GCP is Google Cloud Platform: projects, regions, zones, VMs, networking, IAM, and a few managed services. We only use a small slice of it.

### 1.2 Project, region, zones

**Visual:** Diagram of the project box, then asia-southeast1 splitting into zones b and c. Highlight shortener-ingress-1 and shortener-ingress-2 in different zones.

**VO:** Every resource sits inside a project, and ours keeps everything in asia-southeast1, which is Singapore. A region is made up of zones, and we put our two ingress VMs in zones b and c so one zone going down doesn't take both of them.

### 1.3 Compute Engine

**Visual:** GCP Compute Engine VM instances page, all five VMs visible. Highlight manager, ingress pair, gateway, links.

**VO:** Compute Engine is where the VMs live, and for this recording we have five: a manager, two ingress VMs, one gateway worker, and one links worker. The manager and ingress are e2-medium, and the workers are e2-standard-2.

### 1.4 VPC and Cloud NAT

**Visual:** Network diagram: VPC, subnet, private IPs; Cloud NAT arrow going out to Neon Postgres.

**VO:** All of these sit in a VPC with private IPs, and only the manager has a public SSH address, so everything else is reached through internal addresses. Cloud NAT lets the private VMs pull packages and talk to Neon, our external Postgres database.

### 1.5 The public front door

**Visual:** GCP forwarding rules for ports 80 and 443, then a simple L4 diagram: packets go through, not an HTTP proxy.

**VO:** The public application door is GCP's regional external passthrough Network Load Balancer, and it holds a single regional anycast IP with two forwarding rules, port 80 and port 443. It's layer four and it doesn't proxy, so our Envoy ingress VMs still terminate TLS and make the routing decisions. We picked GCP partly for this: a public anycast IP without another VM to manage.

### 1.6 Quotas

**Visual:** Quotas page filtered to CPUS_ALL_REGIONS and INSTANCES at asia-southeast1. Show 12 and 8.

**VO:** The last GCP idea that matters here is quota. Every project gets a ceiling on CPUs and instances, and that ceiling, not our autoscaler, decides how many workers can actually exist. It comes back in the testing part, and it explains a lot of what you'll see later.

### 1.7 Hand-off

**Visual:** Cut from GCP console to the app diagram or a browser showing a short link redirecting.

**VO:** That's most of the GCP vocabulary you need for this. Everything after this is how we used those pieces to run a very small service.

---

## Part 2: Our implementation

**Title card:** Part 2: Our implementation

### 2.1 The app

**Visual:** Browser: short link to example.com. Cut to repo tree with cmd/gateway, cmd/auth, cmd/links.

**VO:** The application itself is a URL shortener, which is a fancy way of saying it turns a short code into a 302 redirect. It's intentionally small, because the infrastructure is the thing we actually wanted to show.

### 2.2 Three services

**Visual:** Three boxes: gateway, auth, links, each labelled Go binary, systemd, one VM.

**VO:** We have three services in the codebase: gateway, auth, and links, and each is a Go binary that runs under systemd on its own VM when deployed. The gateway is the public entry point, auth handles accounts and sessions, and links stores and resolves the short URLs.

### 2.3 Gateway routes

**Visual:** Gateway source or route table; arrows to auth and links. Mention anonymous GET and authenticated link creation.

**VO:** The gateway sends /api/auth to auth, and it sends /api/links plus the redirect route to links. Redirects are public, while creating a link requires a valid session, and the gateway strips identity headers from incoming requests before anything downstream sees them.

### 2.4 Local sidecar and xDS

**Visual:** Gateway VM diagram: gateway process next to Envoy sidecar on localhost; xDS pushing separate endpoint views.

**VO:** Each gateway VM also runs a local Envoy sidecar on localhost, so its calls to internal services never go back out through ingress. The sidecar gets only auth and links endpoints over xDS, while the public ingress Envoy gets only gateway endpoints, so neither one gets the full list.

### 2.5 The controller

**Visual:** Controller source and a short loop diagram: list VMs, probe /readyz, compare desired, create or drain, publish xDS.

**VO:** The thing creating and deleting workers is our own controller, running on the manager. It's a small Go service that talks to the GCE API, probes /readyz, keeps each pool at its desired size, and publishes endpoint changes over xDS.

### 2.6 Auth is its own episode

**Visual:** Architecture diagram with auth greyed out; dashboard showing 2 of 4 workers. Repo still shows auth code.

**VO:** One thing to flag: auth isn't deployed in the live build for this recording. We removed its pool to stay inside the GCP CPU quota, so this run is gateway and links only, and auth gets its own video.

### 2.7 Data and hand-off

**Visual:** Links calling Neon; brief code snippet of a Postgres insert and redirect lookup. Cut to the five-VM list and Terraform files.

**VO:** Links talks to Neon Postgres outside GCP, and auth uses the same database for users and sessions when it's deployed; the workers themselves don't hold state. So the app is simple, and the interesting part is keeping those VMs healthy, reachable, and able to recover when one disappears.

---

## Part 3: Our infra

**Title card:** Part 3: Our infra

**Layer order:** 1. GCP anycast NLB -> 2. Manager -> 3. Ingress Envoy pair -> 4. Gateway + local sidecar

### 3.1 One layer at a time

**Visual:** Full architecture diagram, then a highlight sweeps down through four bands: GCP anycast, manager, ingress, gateway.

**VO:** We'll take the infrastructure one layer at a time, from the public edge down to the workers. The fixed parts are Terraform, and up.sh and down.sh wrap the whole deployment, but the worker pools themselves are managed at runtime by our controller.

### 3.2 Layer 1: GCP anycast

**Visual:** GCP forwarding rules for ports 80 and 443, the anycast IP, and the NLB backend health check.

**VO:** First is the only managed part of our data plane: GCP's regional external passthrough Network Load Balancer. It owns one regional anycast IP, two forwarding rules for ports 80 and 443, and the health checks that decide which ingress VM receives traffic.

### 3.3 Why GCP owns this layer

**Visual:** Simple diagram: outside world to anycast IP; packets pass through to our Envoy ingress VMs. Cross out a self-built BGP or anycast box.

**VO:** We let GCP own this piece because advertising an anycast IP and steering it across backends is the one thing we can't reasonably build inside a cloud project ourselves. It's a layer-four passthrough, not an HTTP proxy, so the TLS handshake and every routing decision still happen on our own VMs.

### 3.4 Layer 2: the manager

**Visual:** Manager VM highlighted; boxes for controller, xDS server, Prometheus, Grafana, Alertmanager, snapshot API.

**VO:** The next layer is the manager, a single e2-medium VM that is the control plane for everything behind the load balancer. It runs our Go controller, the xDS server, and the observability stack, and its service account has just enough Compute access to manage workers without any static keys.

### 3.5 Manager: controller loop

**Visual:** Controller code and reconcile loop: list VMs, probe /readyz, compare desired size, create or drain, publish xDS.

**VO:** The controller talks to the GCE API to create and delete worker VMs, probes each worker's /readyz every two seconds, and publishes the healthy endpoint list over xDS. It's also where each pool's desired size lives, so autoscaling and self-healing meet in the same loop.

### 3.6 Manager: scaling and healing policy

**Visual:** Policy diagram: gateway 60 percent target, links 20 percent target; three samples up, six down, cooldown 30 seconds, drain 10 seconds; then a separate health-probe path.

**VO:** Autoscaling uses average pool CPU with a 60 percent target for gateway and a 20 percent target for links: three ten-second samples up, six down, a 30-second cooldown, and a ten-second drain, because a new gateway takes around 100 seconds to become healthy and we don't want the pool to flap. Self-healing is separate: if a worker stays unhealthy past its grace period, the controller creates a replacement and drains the bad one, regardless of CPU.

### 3.7 Manager: observability

**Visual:** Prometheus targets, Grafana, Alertmanager; snapshot API and static GitHub Pages dashboard.

**VO:** The manager also runs Prometheus, Grafana, and Alertmanager, and exposes a read-only snapshot API for the dashboard. The dashboard itself is static GitHub Pages, polls that snapshot every couple of seconds, and shows CPU, workers, events, and HTTP edges over a five-minute window.

### 3.8 Manager: why one VM

**Visual:** Crossed-out Kubernetes logo and managed instance-group autoscaler; highlight single manager VM and its SPOF note.

**VO:** We chose one manager and our own controller instead of Kubernetes or a managed instance-group autoscaler because at this size a cluster costs more than the app, and the controller gives us probes and xDS in the same loop. The tradeoff is that the manager is a single point of failure for control, and SSH to it is limited to our current admin IP.

### 3.9 Layer 3: ingress with Envoy

**Visual:** Two ingress VMs in zones b and c; Envoy config; TLS certificate; HTTP to HTTPS redirect; public route to gateway only.

**VO:** Below the NLB sits the ingress layer: two fixed e2-medium VMs, one in each of two zones, running Envoy from Docker. Envoy terminates TLS with a Let's Encrypt certificate, redirects HTTP to HTTPS, and sends application traffic only to the gateway pool, with one read-only exception for the dashboard snapshot path to the manager.

### 3.10 Ingress: discovery and decisions

**Visual:** xDS gateway endpoints to ingress; admin port closed to public; note: fixed ingress, autoscaling deferred.

**VO:** The ingress Envoys get their gateway endpoints from the manager over xDS, and they don't know auth or links exist; their admin port is reachable only from the manager. We kept them fixed instead of autoscaling because two e2-medium Envoys had enough headroom for our test loads, and the NLB health checks mean losing one doesn't lose the front door.

### 3.11 Layer 4: gateway and sidecar

**Visual:** Gateway VM highlighted: gateway Go process plus local Envoy sidecar; sidecar on localhost; private IP; e2-standard-2.

**VO:** The lowest layer is the gateway pool: e2-standard-2 VMs, one to two, each running the gateway service plus a local Envoy sidecar on localhost. The sidecar isn't a separate VM; it's a container next to the gateway on the same host, and workers have no public IPs.

### 3.12 Gateway: what the app routes

**Visual:** Gateway route table: /api/auth to auth; /api/links and GET /{code} to links. Show public redirect, session-required link creation, stripped identity headers.

**VO:** The gateway sends /api/auth to auth, and /api/links plus the redirect route to links. Redirects are public, link creation needs a valid session, and the gateway strips identity headers from incoming requests before forwarding.

### 3.13 Gateway: sidecar load balancing

**Visual:** Gateway app calls localhost. Sidecar has one cluster for auth and one for links; xDS pushes all healthy endpoints; requests spread across multiple worker instances.

**VO:** This is where the gateway layer does its own load balancing. The gateway app doesn't do service discovery: its auth and links URLs point at the local sidecar, and that sidecar has a cluster for each service, filled by xDS with every healthy auth and links endpoint, and balances requests across them.

### 3.14 Gateway: two endpoint views

**Visual:** Manager xDS view: ingress gets gateway endpoints; gateway sidecars get auth and links. Highlight no hairpin and separate lists.

**VO:** The sidecar only receives auth and links endpoints, while the ingress Envoy only receives gateway endpoints, so neither one gets the full list and internal calls don't hairpin back through ingress. We chose a per-gateway sidecar over one shared internal load balancer because it removes a hop and a failure domain.

### 3.15 Gateway: readiness and scale-out

**Visual:** Gateway readiness check includes sidecar admin; new gateway boots, gets sidecar, receives current auth and links endpoint lists; endpoints update automatically.

**VO:** Gateway readiness includes the sidecar's admin ready check, so a gateway doesn't join the pool until its local proxy can route. When gateway CPU crosses target, the controller adds another gateway worker, and that new worker brings its own sidecar and gets the current auth and links endpoint lists automatically.

### 3.16 Sharp edges

**Visual:** README deferred improvements list: manager SPOF, fixed ingress, min one, quota; note what we'd change.

**VO:** We also know the sharp edges: the manager is a single point of failure, ingress is fixed, every pool has a minimum of one, and GCP quota caps the whole scaling story. If we kept going, the first fixes would be a proper quota bump, better signals for database-bound services, and maybe a managed database with backups.

### 3.17 Hand-off

**Visual:** Cut to terminal running k6 and the dashboard beside it.

**VO:** That's the design in one pass, layer by layer. Now let's actually push it and see what it does.

---

## Part 4: Several of our testing

**Title card:** Part 4: Several of our testing

### 4.1 Testing setup

**Visual:** Split screen: k6 terminal on one side, live dashboard on the other. Title card: Several of our tests.

**VO:** We ran several tests, and the point wasn't just to collect green checkmarks. We wanted to see where the design hit its limits, and all of these runs are from the earlier full three-pool build before we trimmed the live topology to gateway and links.

### 4.2 Gateway autoscale

**Visual:** k6 gateway run scrolling; title overlays: 1,500 redirects per second, 236,638 requests, 0 failures. Then dashboard CPU curve crossing 60 percent, Scale up Gateway 1 to 2, new worker Booting then Healthy, CPU settling near 37 percent.

**VO:** First, the gateway test: k6 sends 1,500 redirects per second through the public anycast IP for about three minutes, and that run did 236,638 requests with zero failures and a p95 around 102 milliseconds. Gateway CPU climbed to about 67 percent, and after three samples the controller scaled it from one worker to two. Both HTTP edges carried about 1,500 requests per second with zero errors, so the extra capacity showed up before users saw a failure.

### 4.3 Full-stack default, earlier run (optional)

**Visual:** Archived T-048 screenshot or footage: auth worker visible, gateway 2 of 4, HTTP auth edge active. Label: earlier full three-pool run. Optional block.

**VO:** We also ran the full-stack default before trimming auth: 1,500 redirects plus two logins per second. That did 206,969 requests with zero failures and a p95 of 75 milliseconds, gateway scaled from one to two, and auth and links stayed around 31 and 28 percent CPU. It was also where the quota became obvious, because only one spare worker fit and gateway took it.

### 4.4 Self-heal

**Visual:** k6 at 50 redirects per second; terminal deletes the only links VM. Dashboard: links workers 1 to 0, error rate climbs, first 503 at 5 seconds and recovery at 100 seconds. Then replacement worker and Self-heal event.

**VO:** Then we did something a little mean: we ran 50 redirects per second and deleted the only links worker on purpose. The first 503 came about five seconds after the delete, and redirects didn't return until 100 seconds after the delete, so that's a 95-second outage with about 87 percent failed requests. The controller created a replacement and recorded a self-heal event, and this is not a zero-downtime test, because a minimum of one means there is a gap.

### 4.5 Links: the DB surprise

**Visual:** Direct links load chart; CPU near 28 percent while p95 climbs to about one second. Annotate default pool of four connections. Then temporary pool of 16, 4,343 rps, p95 82 ms, CPU 65 percent, Scale up Links 1 to 2; then restore setting.

**VO:** The links pool had its own surprise: with the default database pool of four connections, direct redirect load plateaued around 1,400 requests per second with p95 near one second while CPU was still around 28 percent, so the CPU autoscaler had nothing to react to. After temporarily raising the connection pool to 16, the dedicated run averaged 4,343 requests per second at a p95 of 82 milliseconds, and a top-up of 1,100 requests per second in the final seconds pushed CPU to 65 percent and triggered the scale-up. We restored the pool setting afterward, because that was a test-only change.

### 4.6 Auth: a teaser (optional)

**Visual:** Archived auth run: two auth workers at 68 percent, a third worker Provisioning, 35 percent gateway-to-auth errors. Label: another episode. Optional block.

**VO:** We also tested auth, and that's the one where eight logins per second pegged one worker at 100 percent CPU, two workers were still at 68 percent, and the third was blocked by quota. That's a whole other episode, because the fix is rate limiting and tuning the password hash cost, not just adding workers.

### 4.7 The quota lesson

**Visual:** Quota page and a simple budget: full topology 9 CPU units before scaling, 12 limit; one extra worker at a time; requests for more rejected.

**VO:** The last lesson was quota. The project limits were 12 CPUs and 8 instances, and the full three-pool setup used nine CPU units and six instances before scaling. Only one extra worker fit at a time, and requests beyond that were rejected by quota.

### 4.8 What we actually record

**Visual:** Current five-VM stack and 2 of 4 dashboard; auth pool removed from config while auth source remains.

**VO:** For this recording we cut auth from the live topology and kept gateway and links, which is why the dashboard shows two workers out of four. It was the cleanest way to show autoscaling and self-healing inside the quota we had.

### 4.9 Closing

**Visual:** Slow pan over architecture diagram, then dashboard, then terminal, then end card.

**VO:** The app itself was straightforward. The harder part was deciding what to scale, what to replace automatically, and which limits to document.

### 4.10 End card

**Visual:** End card: Shortener Fleet on GCP. Repo link and dashboard link. Maybe display the five VM names small.

**VO:** It's not a production platform, but it's a system whose behavior we can explain, measure, and tear down with one command. That's what I wanted from this project.

---

## Existing evidence you can cut in

- Gateway scale-up: [T-046 gateway screenshot](testing/runs/T-046-gateway-scale-up.png)
- Auth test (optional block 4.6): [T-046 auth screenshot](testing/runs/T-046-auth-scale-up.png)
- Links pool test: [T-046 links screenshot](testing/runs/T-046-links-scale-up.png)
- Self-heal test: [T-047 screenshot](testing/runs/T-047-selfheal.png)
- Earlier full-stack default (optional block 4.3): [T-048 screenshot](testing/runs/T-048-default-showcase.png)

## Short-cut guide

- **Full cut, about 12 to 13 minutes:** use every block.
- **Tighter cut, about 11 to 12 minutes:** drop 4.3 and 4.6. All Part 4 results are from the earlier full three-pool runs; establish that in 4.1 rather than implying they were recorded on the reduced stack.
- **If you have no archived auth footage:** drop 4.3 and 4.6. The gateway test, self-heal test, links test, and quota lesson still tell the story.
- **If you need a hard stop under 10 minutes:** also tighten 3.2, 3.6, 3.8, 3.10, and 4.5, or move the links DB finding into a separate video.

## Fact sheet for the edit

- Capped default (T-049): 1,500 then 2,600 redirects per second; 633,509 requests, 0 failed, p95 76.61 ms; gateway and links both scaled 1 to 2; at 2,600 rps gateway held about 60.6 to 62.3 percent CPU at the two-worker cap.
- Capacity staircase (T-050): 2,600 rps is the clean point; the knee is between 2,600 and about 3,000 rps. At the 3,600 target the system delivered 3,611 rps with 7.06 percent errors and 2.04s p95; the highest delivered throughput was about 3,700 rps, not healthy. Both ingress VMs reached about 100 percent CPU while gateway reached 82 to 94 percent and links stayed near 32 percent, so ingress and gateway are co-bottlenecks.
- Gateway test: 1,500 redirects per second, 236,638 requests, 0 failures, p95 about 102 ms, gateway CPU about 67.5 percent, scale 1 to 2, post-scale CPU about 37 percent.
- Full-stack default (earlier three-pool run): 1,500 redirects per second plus 2 logins per second, 206,969 requests, 0 failures, p95 75.14 ms, gateway 1 to 2, auth 30.99 percent CPU, links 27.85 percent CPU.
- Self-heal: 50 redirects per second, 5,501 requests, first 503 after 5 seconds, 302 restored after 100 seconds, 95-second observed outage, 87.16 percent failed requests, replacement links worker, self-heal event.
- Links direct load: default pool of 4 connections plateaued around 1,400 rps at p95 near 1 second with CPU near 28 percent. With pool of 16: 4,343.6 rps, 0 failures, p95 82.15 ms, plus a 1,100 rps manager top-up that pushed CPU peak to 65.2 percent and triggered scale 1 to 2; setting restored afterward.
- Gateway self-heal (T-051): delete the only gateway worker at 50 redirects per second; first 503 at 6 seconds, 302 again at 207 seconds (201-second outage), replacement healthy after 168 seconds, 92.73 percent failed requests.
- Auth (optional teaser): 8 logins per second, one worker at 100 percent CPU, two workers at 68.2 percent, third blocked by quota, about 35.6 percent gateway-to-auth errors at the snapshot.
- Quota: global CPUS_ALL_REGIONS limit 12 and 8 instances; regional CPUS 32 is not binding. Reduced showcase baseline 7 CPU units and 5 instances; both pools are capped at 2, so gateway 2 + links 2 uses 11 CPU units and 7 instances. A third worker would need 13. Historical full-topology baseline 9 / 6; old configured maxima 25 / 14.
