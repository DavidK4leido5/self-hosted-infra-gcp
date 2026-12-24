# GCP deployment

GCP is billed only while it is up. Keep it torn down unless you are using it.

Run from Git Bash in the repository root:

    bash infra/gcp/up.sh
    # use the https://<anycast-ip>.sslip.io URL printed at the end
    bash infra/gcp/down.sh

The current state is torn down. See [docs/testing/TEST-LOG.md](../../docs/testing/TEST-LOG.md)
for lifecycle test history.

## Topology

This deployment runs on Compute Engine behind a regional external passthrough
Network Load Balancer. The NLB is the managed anycast frontend; Envoy runs on
two private ingress VMs behind it, and gateway workers call auth and links
directly through a local Envoy sidecar. There is no single LB VM and no
internal load balancer listener.

- **NLB frontend**: one regional external anycast address and two TCP
  forwarding rules, 80 and 443, sharing that address. Both rules target one
  regional EXTERNAL backend service (protocol TCP) with two unmanaged zonal
  instance groups, one per ingress VM in zones asia-southeast1-b and
  asia-southeast1-c. A regional TCP health check probes port 80 on both VMs.
  The NLB is passthrough, not a proxy: packets keep the anycast destination IP
  and their destination port, so Envoy binds 0.0.0.0 on 80 and 443.
- **Ingress VMs** (shortener-ingress-1 and shortener-ingress-2, e2-medium,
  20GB pd-standard, private only, tag shortener-ingress, label role=ingress):
  Terraform-managed, two fixed VMs, one in each zone. Each runs Envoy in Docker
  with --network host and no published port mapping. Envoy owns public 443
  (TLS) and 80 (HTTP 301 to HTTPS), rejects /metrics with 404, and exposes its
  admin listener on 0.0.0.0:9901. Both ingress VMs use the no-role worker
  service account with logging.write scope. They are not controller workers
  and do not carry shortener-managed or shortener-pool labels.
- **Manager VM** (shortener-manager, e2-medium, ephemeral external IP): runs
  the fleet controller as a systemd service and runs Prometheus, Grafana,
  Alertmanager, and alert-sink in Docker Compose. The controller creates and
  deletes worker VMs, serves bootstrap files, artifacts, Prometheus HTTP service
  discovery, and the xDS endpoint, and runs worker-pool autoscaling. The
  manager service account has roles/compute.instanceAdmin.v1,
  roles/iam.serviceAccountUser, and roles/compute.viewer at project level.
- **Worker VMs**: not created by Terraform. The controller creates three pools
  from infra/gcp/pools.json (gateway, auth, links; e2-standard-2). Workers are
  labelled shortener-managed=true and shortener-pool=<pool>, carry the
  shortener-worker tag plus their pool tag (shortener-gateway,
  shortener-auth, or shortener-links), have no public IP, and use Cloud NAT for
  egress. Gateway workers also run a local Envoy sidecar in Docker
  (--network host). Auth and links workers run only their service.
- **PostgreSQL**: the managed Neon database remains external and persists across
  up/down cycles.

The manager and ingress VMs run stock Ubuntu 24.04 with docker.io,
docker-compose-v2, ca-certificates, and curl installed by startup.sh. Worker
VMs use the stock Ubuntu 24.04 image. The controller puts a startup script in a
worker's metadata; it installs curl, and for gateway workers also Docker,
before fetching the service bootstrap from the manager. Gateway services start
with AUTH_URL and LINKS_URL pointing at the local sidecar
(http://127.0.0.1:10000), and their /readyz checks the sidecar admin readiness
endpoint at http://127.0.0.1:9902/ready. Auth and links workers have no Docker
and listen directly on 8081 and 8082.

## Traffic path

    client -> NLB anycast:443 -> ingress-1 or ingress-2 Envoy -> gateway worker :8080

    gateway worker -> local Envoy sidecar 127.0.0.1:10000 -> auth worker :8081
                                                          -> links worker :8082

One exact diagnostics path is routed differently: `GET /dashboard/snapshot`
from the ingress Envoy goes to the manager's controller on port 8080. It is a
read-only, CORS-enabled JSON snapshot for the operations dashboard and carries
no application traffic.

- Only the NLB anycast address is public. Ingress VMs have no external IP and
  accept 80/443 from 0.0.0.0/0, which also admits the NLB TCP health probes.
- The NLB TCP:80 health check determines which ingress VMs receive new
  connections. During certificate issuance only ingress-1 listens on port 80
  (certbot standalone), so the NLB routes port 80 to ingress-1 while ingress-2
  is idle and unhealthy. After both Envoy containers start, both ingress VMs
  become healthy and the NLB distributes traffic across them.
- The ingress Envoy xDS node id is shortener-ingress. The controller publishes
  only the gateway pool to that node. Ingress Envoy health-checks each gateway
  endpoint on /readyz and round-robins across healthy endpoints.
- Each gateway worker has a local Envoy sidecar with xDS node id
  shortener-gateway-sidecar. The controller publishes only the auth and links
  pools to that node. The sidecar listens on 127.0.0.1:10000 and has a loopback
  admin listener on 127.0.0.1:9902. Gateway readiness fails while the sidecar is
  not ready, so the ingress Envoy removes a gateway until its sidecar is ready.
- Auth and links workers receive direct traffic from the gateway sidecar on
  8081 and 8082. There is no shared internal LB listener any more.
- Prometheus gets worker targets from the controller's
  /prometheus/targets?pool=<pool> HTTP service discovery endpoint using the
  Compose host.docker.internal gateway alias. The gateway, auth, and links jobs
  are unchanged. The envoy job scrapes /stats/prometheus on both ingress admin
  endpoints (rendered with the two ingress private IPs at port 9901). The
  controller itself has no /metrics endpoint, so it is not scraped.
- Each gateway exports client-side upstream HTTP metrics for its auth and links
  calls: `shortener_upstream_http_requests_total{service="gateway",upstream,status}`
  and `shortener_upstream_http_request_duration_seconds_bucket{...}`. The
  controller's `/dashboard/snapshot` endpoint combines these with controller
  state and Prometheus history for the dashboard's `httpEdges` (ingress ->
  gateway, gateway -> auth, gateway -> links).

## Firewall rules

Terraform creates these ingress rules; everything else is denied:

- SSH (22) from the admin source ranges to the manager only.
- Public TCP 80 and 443 from 0.0.0.0/0 to ingress-tagged VMs (also covers NLB
  health check source ranges).
- Manager to ingress VMs: TCP 22 (up.sh SSH jump) and TCP 9901 (admin and
  Prometheus scrape).
- Ingress VMs to manager: TCP 18000 (xDS control plane).
- Ingress VMs to manager: TCP 8080, for the exact public `/dashboard/snapshot`
  path only (the ingress Envoy route; the controller endpoint is read-only).
- Gateway-tagged workers to manager: TCP 18000 (gateway sidecar xDS).
- Manager to workers: TCP 8080-8082 (Prometheus scrape).
- Workers to manager: TCP 8080 (bootstrap and artifacts).
- Ingress VMs to gateway-tagged workers: TCP 8080.
- Gateway-tagged workers to auth- and links-tagged workers: TCP 8081 and 8082.

All VMs have default egress. Ingress and worker VMs have no external IP and use
Cloud NAT for package installs, Docker image pulls, and Neon connections.
Inbound SSH to ingress VMs is allowed only from the manager; management access
uses the manager as a jump host.

## Prerequisites

- Git Bash on Windows with terraform, gcloud, ssh, scp, curl, and nslookup or
  getent on PATH.
- gcloud authenticated with an account that can manage Compute Engine, load
  balancing, service accounts, and project IAM in the project configured in
  variables.tf. Compute Engine and IAM APIs must be enabled.
- SSH private key at ~/.ssh/shortener_gcp (override with SHORTENER_SSH_KEY). The
  matching public key is in ssh_keys.pub.
- Managed PostgreSQL DSN at ~/.config/shortener-gcp/db-url.txt (override the
  directory with SHORTENER_CONFIG_DIR).
- The admin login file at ~/.config/shortener-gcp/admin.txt is only printed for
  convenience. up.sh does not create the admin user or run migrations; the
  existing Neon database already contains the schema and admin.
- Certbot email defaults to test.dev.072400@gmail.com; override with
  CERTBOT_EMAIL.
- Docker does not need to be installed locally. It is installed by startup.sh
  on the manager and ingress VMs and by the controller bootstrap on gateway
  workers.
- Public DNS for <anycast-ip>.sslip.io must resolve to the NLB anycast address;
  up.sh waits for it before certificate issuance.

On Windows, restrict the private key ACL or OpenSSH rejects it:

    icacls "$HOME\.ssh\shortener_gcp" /inheritance:r /grant:r "$(whoami):R"

## What up.sh does

1. Runs terraform apply with SSH restricted to the current public IP. Terraform
   creates the anycast address, NLB backend service, two forwarding rules,
   ingress VMs and their instance groups, manager, VPC/subnet, router/NAT,
   service accounts, IAM, and firewall rules. It creates no worker VMs.
2. Waits for SSH and Docker bootstrap on the manager and both ingress VMs.
   Ingress SSH goes through the manager as a jump host. up.sh uses an explicit
   ProxyCommand rather than -J because OpenSSH -J does not pass -i to the jump
   host, and the dedicated shortener_gcp key is not normally in ssh-agent.
3. Uploads git HEAD to /opt/shortener on the manager.
4. Builds gateway, auth, links, and controller binaries in a golang:1.27.5
   container and installs the service binaries under
   /opt/shortener/artifacts/{gateway,auth,links} and the controller at
   /opt/shortener/bin/controller.
5. Renders observability/prometheus/prometheus.gcp.yml with both ingress private
   IPs and installs observability/prometheus/prometheus.gcp.rendered.yml on the
   manager.
6. Starts the manager Compose stack (compose.manager.yaml) with alert-sink built
   from the repository Dockerfile, then waits for Prometheus, Grafana, and
   Alertmanager health.
7. Writes /etc/shortener/controller.env (mode 0600), installs
   shortener-controller.service, starts it, and waits for /healthz and /readyz
   on the manager (up to 15 minutes). The controller creates the initial worker
   VMs while this wait runs. Gateway workers install Docker and their Envoy
   sidecar during bootstrap, so this phase is slower than the old LB topology.
8. Waits for DNS for <anycast-ip>.sslip.io, removes any existing ingress Envoy
   containers, and reuses the certificate on ingress-1 only if both files exist
   and the certificate is valid for at least 7 more days.
9. If a certificate is needed: pulls the certbot image, starts a temporary
   BusyBox HTTP listener on ingress-1 port 80, and waits for a public HTTP
   response through the NLB. This confirms the TCP:80 health check has marked
   ingress-1 healthy before ACME validation. It stops the preflight and
   immediately runs certbot/certbot standalone in Docker with --network host,
   --key-type rsa --rsa-key-size 2048, retrying up to four attempts. The
   certificate is written to /etc/letsencrypt/live/<domain> on ingress-1.
10. Copies fullchain.pem and privkey.pem from ingress-1 to a root-only
    /etc/letsencrypt/live/<domain> directory on ingress-2 over SSH through the
    manager jump. It pulls envoyproxy/envoy:v1.39.6 on both ingress VMs.
11. Renders infra/gcp/ingress/envoy.yaml with the manager private IP and public
    domain, installs and validates it on both ingress VMs, and starts the
    shortener-ingress container with --network host and the Let's Encrypt and
    config mounts. No -p flags are used: host networking lets Envoy receive
    passthrough NLB packets addressed to the anycast IP on ports 80 and 443.
12. Waits for public HTTPS https://<anycast-ip>.sslip.io/healthz, re-checks
    controller /readyz, and prints the URL, ingress SSH jump commands, and SSH
    tunnel instructions for Grafana, Prometheus, Alertmanager, and both ingress
    Envoy admin endpoints.

up.sh deploys committed files at git HEAD. Commit application, NLB/ingress,
pool, and controller changes before running it. It warns if the working tree is
dirty.

## What down.sh does

1. Stops shortener-controller on the manager over SSH so it cannot recreate
   workers during teardown. If SSH stop fails, it stops the shortener-manager VM
   with gcloud instead.
2. Deletes controller-created worker VMs in the Terraform zone, found by the
   shortener-managed=true label and by the shortener-<pool>-* name pattern,
   with CRLF-safe parsing of gcloud output.
3. Runs terraform destroy for the NLB forwarding rules, backend service,
   health check, instance groups, ingress VMs, manager VM, anycast address,
   VPC, subnet, router, NAT, firewall rules, service accounts, and IAM.

It keeps the managed Neon database, local credentials, SSH key, and
infra/gcp/terraform.tfstate. Certificates live on the ingress VMs, so down.sh
does not preserve them; the next up.sh requests a certificate for the newly
allocated anycast IP.

## Access when up

The URL, anycast IP, manager IP, and ingress names/IPs are printed by up.sh.
The manager services bind to loopback on the manager VM and are not exposed to
the public internet. Ingress VMs are private and have no direct admin SSH rule.
Use the manager as a jump host:

    ssh -i "$HOME/.ssh/shortener_gcp" \
      -o "ProxyCommand=ssh -i $HOME/.ssh/shortener_gcp -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -W %h:%p dev@<MANAGER_IP>" \
      dev@<INGRESS_1_PRIVATE_IP>

Use the same command with <INGRESS_2_PRIVATE_IP> for ingress-2. An explicit
ProxyCommand is shown because OpenSSH -J does not pass -i to the jump host;
if ~/.ssh/shortener_gcp is your default key or is loaded in ssh-agent,
ssh -J dev@<MANAGER_IP> works as well.

Forward the manager dashboards and both ingress Envoy admin listeners through
the manager:

    ssh -i "$HOME/.ssh/shortener_gcp" -N \
      -L 3000:127.0.0.1:3000 \
      -L 9090:127.0.0.1:9090 \
      -L 9093:127.0.0.1:9093 \
      -L 9901:<INGRESS_1_PRIVATE_IP>:9901 \
      -L 9902:<INGRESS_2_PRIVATE_IP>:9901 \
      dev@<MANAGER_IP>

- Grafana: http://127.0.0.1:3000 (admin / local-grafana-password)
- Prometheus: http://127.0.0.1:9090
- Alertmanager: http://127.0.0.1:9093
- Ingress-1 Envoy admin: http://127.0.0.1:9901
- Ingress-2 Envoy admin: http://127.0.0.1:9902

Manager -> ingress port 9901 is allowed only from the manager tag, so the admin
endpoints stay private. The controller also exposes /healthz, /readyz, and
/status on the manager without a public listener.

## Certificates

- One Let's Encrypt certificate covers <anycast-ip>.sslip.io. The RSA private
  key is generated by certbot on ingress-1 and copied as a regular file to
  ingress-2 at /etc/letsencrypt/live/<domain>/privkey.pem alongside
  fullchain.pem.
- During issuance only ingress-1 listens on port 80, so the NLB TCP:80 health
  check makes ingress-1 the only healthy target. up.sh preflights this routing
  with a temporary listener before starting certbot, and certbot also retries.
- Both ingress Envoy containers mount /etc/letsencrypt read-only and run as root
  inside the container (ENVOY_UID=0) so they can read the root-only key.
- A valid certificate already present on ingress-1 (at least 7 days remaining)
  is reused if up.sh is run again without tearing down the ingress VMs.
  Renewal is not automated. Running down.sh destroys the ingress VMs and the
  anycast address, so the next up.sh issues a fresh certificate.

## Ingress scaling and availability

The two ingress VMs are fixed Terraform resources, one per zone. They are not
part of the controller worker pools, are not autoscaled, and do not carry
controller labels. The regional NLB health-checks both VMs on TCP 80 and sends
new connections only to healthy ingress VMs. Docker restart=unless-stopped and
GCE automatic restart cover simple process or host recovery; replacing a lost
VM requires terraform apply (or recreating the resource) because there is no
managed instance group or ingress autoscaler yet. Existing TCP connections to a
failed ingress VM are not preserved by a passthrough NLB.

## Configuration files

- main.tf, outputs.tf, variables.tf, versions.tf: Terraform resources, outputs,
  and provider configuration. Outputs include anycast_ip, lb_domain, manager_ip,
  manager_private_ip, ingress_1_name, ingress_1_private_ip, ingress_2_name,
  ingress_2_private_ip, project_id, region, zone, network_name, subnetwork_name,
  worker_image, manager_sa_email, worker_sa_email, and worker_tag. There is no
  lb_ip or lb_private_ip output.
- up.sh, down.sh: lifecycle scripts.
- startup.sh: first-boot Docker install for manager and both ingress VMs.
- shortener-controller.service: systemd unit. It reads
  /etc/shortener/controller.env and runs /opt/shortener/bin/controller.
- ingress/envoy.yaml: public ingress Envoy template with __MANAGER_IP__ and
  __DOMAIN__ placeholders, rendered by up.sh. Its node id is shortener-ingress;
  it has xds_cluster, a gateway EDS cluster, a static dashboard_api cluster
  pointing at manager :8080, public 443, HTTP-to-HTTPS 80, no 10000 listener,
  and admin on 0.0.0.0:9901. The only non-gateway route is the exact read-only
  `/dashboard/snapshot` path. The old single-LB template under lb/ has been
  removed.
- pools.json: worker pool names, ports, sizes, machine types
  (e2-standard-2), and autoscaling policy consumed by the controller. Ingress
  VMs are not in this file.
- compose.manager.yaml (repo root): manager observability stack. It mounts
  observability/prometheus/prometheus.gcp.rendered.yml generated by up.sh.
- observability/prometheus/prometheus.gcp.yml (repo root): Prometheus template
  using controller HTTP service discovery for gateway, auth, and links, and
  __INGRESS_1_PRIVATE_IP__ / __INGRESS_2_PRIVATE_IP__ for the envoy job.

The controller environment contract written by up.sh is:

    PROJECT_ID, ZONE, REGION, NETWORK_NAME, SUBNETWORK_NAME, WORKER_IMAGE,
    WORKER_SERVICE_ACCOUNT, WORKER_TAG, MANAGER_URL, DATABASE_URL, COOKIE_SECURE,
    POOLS_CONFIG, ARTIFACTS_DIR, PROMETHEUS_URL, XDS_LISTEN, HTTP_LISTEN

LB_PRIVATE_IP and XDS_NODE_ID are no longer set. The controller fixes its xDS
view node ids in code: shortener-ingress gets gateway endpoints only, and
shortener-gateway-sidecar gets auth and links endpoints only. WORKER_TAG is
still written as shortener-worker; the controller also defaults to that value.
MANAGER_URL is http://<manager-private-ip>:8080, COOKIE_SECURE=true, and the
controller serves artifacts from /opt/shortener/artifacts, pool config from
/opt/shortener/infra/gcp/pools.json, HTTP on 0.0.0.0:8080, and xDS on
0.0.0.0:18000.

## Known limits

- The NLB is a regional external passthrough product, not a global multi-region
  anycast frontend. It is highly available across the two ingress zones in one
  region; multi-region failover is out of scope.
- There is no ingress autoscaling or managed ingress instance group. Two fixed
  e2-medium ingress VMs are Terraform-managed; a lost ingress VM needs a
  Terraform apply or manual replacement.
- One manager VM runs the controller, xDS, and observability. If it is down,
  existing ingress and gateway sidecars keep their last xDS snapshots, but new
  endpoints, autoscaling, and worker self-healing pause until it returns.
- Worker bootstrap, xDS, ingress/gateway admin endpoints, and Prometheus
  scraping use plain HTTP/gRPC inside the VPC, protected by firewall tags and
  private IPs rather than mTLS.
- The controller runs with project-level instance administration. A production
  deployment should narrow IAM with a custom role if needed.
- Certificate renewal is manual. Certs live on the ingress VMs and are lost on
  down.sh; up.sh reuses a valid cert on ingress-1 only while those VMs survive.
- Autoscaling needs at least the minimum endpoints from each pool before the
  controller reports ready. Availability under a single failed worker depends
  on the pool's min value; set it to 2 or more when testing HA behavior.
- Gateway worker bootstrap pulls Docker and the Envoy sidecar image through
  Cloud NAT; first readiness can take several minutes and is covered by the
  15-minute controller wait in up.sh.

## Local development

The single-VM Compose deployment (compose.yaml) remains for local development.
It is not used by up.sh or down.sh; the GCP topology uses the NLB, ingress
Envoys, and controller-managed worker pools instead.
