# Shortener Fleet on GCP: Showcase Video Script

A four-part walkthrough of the build, the infrastructure decisions, and the tests.

**Format:** four parts, 39 voiceover blocks. Full read at a relaxed pace is about 11 minutes, including pauses.

**Recording build:** the live GCP topology is the five-VM gateway + links build (manager, two ingress Envoys, one gateway, one links worker), with both pools capped at two. Auth is intentionally absent and gets its own episode. Part 4 uses the current capped tests T-049, T-050, and T-051. The links self-heal T-047 was recorded before auth was removed, but the links path is unchanged.

**Voice direction:** Read it like a short explainer, not a project diary. One idea per shot, plain words, short sentences. Use contractions. Let a number land, then move on. The screen can carry the details.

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

**Visual:** Gateway app sends auth and links calls to localhost. The sidecar has two clusters and a live list of healthy workers.

**VO:** Each gateway has a small Envoy sidecar on the same VM. The gateway app just calls localhost, and the sidecar spreads those calls across all healthy workers for that service.

### 3.14 Gateway: two endpoint views

**Visual:** Ingress gets gateway addresses. Gateway sidecars get auth and links addresses. No hairpin.

**VO:** Ingress only knows about gateway workers, and the gateway sidecars only know about auth and links. So internal calls stay inside the VPC and never loop back through ingress.

### 3.15 Gateway: readiness and scale-out

**Visual:** Gateway ready check includes sidecar. New gateway boots with its own sidecar and the current worker list.

**VO:** A gateway is ready only when its sidecar is ready. When the controller adds a new gateway, it starts its own sidecar and gets the current auth and links list.

### 3.16 Sharp edges

**Visual:** Short list: manager is one VM, ingress is fixed, minimum is one, quota is tight.

**VO:** The weak spots are simple: the manager is one VM, ingress is fixed, every pool has a minimum of one, and GCP quota is tight. If we keep going, I'd add more ingress capacity first, then a better scaling signal for links.

### 3.17 Hand-off

**Visual:** Cut to terminal running k6 and the dashboard beside it.

**VO:** That's the whole stack. Now let's push it and see where it breaks.

---

## Part 4: Several of our testing

**Title card:** Part 4: Several of our testing

### 4.1 Testing setup

**Visual:** Split screen: k6 terminal and live dashboard. Title card: Several of our tests.

**VO:** We ran three kinds of tests: the default load, a capacity ramp, and self-heal. Both pools are capped at two workers, so each test shows what the system can do with everything it's allowed to use.

### 4.2 Default load

**Visual:** k6 runs 1,500 rps, then 2,600. Dashboard: both pools step 1 -> 2; zero errors; p95 stays low.

**VO:** The default test starts at 1,500 requests per second and steps up to 2,600. Both gateway and links scale from one worker to two, with zero failures and a p95 of 77 milliseconds. At 2,600, gateway sits around 61% CPU and links around 19%.

### 4.3 Capacity test

**Visual:** Staircase 3,000 -> 4,000 rps; chart: p95 and errors climb; label clean at 2,600.

**VO:** Then we kept raising the load to find the ceiling. At 2,600 requests per second everything is clean; around 3,000, latency jumps to about two seconds and errors start. At 3,600, we got 3,611 requests per second, but 7% failed and both ingress and gateway were near 100% CPU.

### 4.4 Links self-heal

**Visual:** T-047 footage: delete the only links worker at 50 rps; 503s for 95 seconds; replacement appears.

**VO:** For self-heal, we deleted the only links worker while sending 50 requests per second. The first 503 came after five seconds, and the 302 came back 100 seconds later, so about 87% of requests failed. The controller did replace the worker, but with one worker there is a real outage.

### 4.5 Gateway self-heal

**Visual:** T-051 footage: delete the only gateway worker; 503s; new gateway; recovery at 207 seconds.

**VO:** We did the same to gateway, and it was slower. The first 503 came after six seconds, and recovery took 207 seconds, with about 93% of requests failing. A new gateway has to start its own sidecar, so it takes longer than links.

### 4.6 What the tests show

**Visual:** Simple summary: 2,600 clean; around 3,000 the knee; 3,600 errors; single worker deleted means an outage.

**VO:** The results are clear. At two workers per pool, 2,600 requests per second is clean; around 3,000, latency and errors start to climb; and deleting the only worker of a pool causes a real outage.

### 4.7 Closing

**Visual:** Slow pan over the architecture diagram, dashboard, terminal, then end card.

**VO:** This isn't a production platform, but it's a system I can explain, measure, and tear down with one command. That's what I wanted from the project.

### 4.8 End card

**Visual:** End card: Shortener Fleet on GCP. Repo and dashboard links. Five VM names small.

**VO:** Thanks for watching. The code and the full test reports are in the repository.

---

## Existing evidence you can cut in

- Default load (T-049): [T-049 dashboard screenshot](testing/runs/T-049-default-capped-pools.png)
- Capacity ramp (T-050): [T-050 dashboard screenshot](testing/runs/T-050-capacity-staircase.png)
- Links self-heal (T-047): [T-047 screenshot](testing/runs/T-047-selfheal.png)
- Gateway self-heal (T-051): [T-051 dashboard screenshot](testing/runs/T-051-selfheal-gateway.png)

## Cut guide

- **Full cut, about 11 minutes:** use every block.
- **Shorter cut, about 10 minutes:** drop 4.3 (capacity) and 4.5 (gateway self-heal). The default load, links self-heal, and the summary still tell the story.

## Fact sheet for the edit

- Default load (T-049): 1,500 then 2,600 requests per second; 633,509 requests, 0 failed, p95 76.61 ms; gateway and links both scaled 1 to 2; at 2,600 gateway about 61% CPU, links about 19%, ingress 70 to 80%.
- Capacity ramp (T-050): clean at 2,600 rps; the knee is between 2,600 and 3,000. At 3,300 the average was 3,209 rps with 4.23% errors and 2.06s p95. At 3,600 the average was 3,611 rps with 7.06% errors and 2.04s p95. Both ingress VMs reached about 100% CPU while gateway reached 82 to 94% and links near 32%.
- Links self-heal (T-047): 50 requests per second; first 503 at 5 seconds; 302 back at 100 seconds (95-second outage); 87.16% failed requests; replacement links worker; self-heal event duration 43s.
- Gateway self-heal (T-051): 50 requests per second; first 503 at 6 seconds; 302 back at 207 seconds (201-second outage); 92.73% failed requests; replacement healthy after 168s; self-heal event duration 168s.
- Quota and caps: global CPUS_ALL_REGIONS limit 12 and 8 instances; regional CPUS 32 is not binding. Baseline is 7 CPU units and 5 instances. Both pools are capped at 2, so gateway 2 + links 2 uses 11 CPU units and 7 instances. A third worker would need 13.

