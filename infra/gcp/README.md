# GCP deployment

GCP is billed only while it is up. Keep it torn down unless you are using it.

Run from Git Bash in the repository root:

    bash infra/gcp/up.sh
    # use the https://<lb-ip>.sslip.io URL printed at the end
    bash infra/gcp/down.sh

The current state is torn down. See [docs/testing/TEST-LOG.md](../../docs/testing/TEST-LOG.md)
for lifecycle test history.

## Topology

This deployment is self-hosted on Compute Engine. There is no GCP managed load
balancer. Terraform creates only the network, a dedicated Envoy LB VM, a manager
VM, and the IAM needed for the manager to create service workers.

- **LB VM** (`shortener-lb`, `e2-micro`, static external IP): runs Envoy in Docker.
  It terminates TLS, redirects HTTP to HTTPS, serves the public gateway route on
  ports 80/443, and exposes a private listener on port 10000 for gateway-to-service
  traffic. Envoy admin is on port 9901. The VM has the no-role worker service
  account.
- **Manager VM** (`shortener-manager`, `e2-medium`, ephemeral external IP): runs
  the fleet controller as a systemd service and runs Prometheus, Grafana,
  Alertmanager, and alert-sink in Docker Compose. The controller creates and
  deletes worker VMs, serves worker bootstrap files and artifacts, exposes
  Prometheus HTTP service discovery and the xDS endpoint, and runs the autoscaler.
  The manager has a dedicated service account with `compute.instanceAdmin.v1`,
  `iam.serviceAccountUser`, and `compute.viewer`.
- **Worker VMs**: not created by Terraform. The controller creates one pool per
  service in `infra/gcp/pools.json` (`gateway`, `auth`, `links`). Each worker runs
  only its service binary plus systemd, has no public IP, and receives egress
  through Cloud NAT. Workers are labelled `shortener-managed=true` and
  `shortener-pool=<pool>` and carry the `shortener-worker` network tag.
- **PostgreSQL**: the managed Neon database remains external and persists across
  up/down cycles.

The LB and manager each run on stock Ubuntu 24.04 with `docker.io`,
`docker-compose-v2`, `ca-certificates`, and `curl` installed by `startup.sh`.
Worker VMs use the stock Ubuntu 24.04 image. The controller puts a startup
script in each worker's metadata; that script installs `curl` and
`ca-certificates` if needed, fetches the service installer from the manager, and
starts the service with systemd. Workers do not run Docker.

## Traffic path

    client ── HTTPS 443 ──► LB Envoy (public) ──► gateway pool
                                │
    gateway ── HTTP :10000 ────► LB Envoy (private) ──► auth pool
                                  │                     links pool

- Only the LB allows public 80/443. Public traffic reaches the gateway pool only.
- Gateway VMs call the LB private IP on port 10000 for auth and links. The
  internal listener is reachable only from worker-tagged VMs.
- Envoy discovers worker endpoints through xDS from the controller at
  `shortener-lb` node id. The controller watches labelled GCE instances in its
  zone and publishes the current endpoints per pool. Envoy health-checks the
  service `/readyz` endpoints and round-robins across healthy workers.
- Prometheus gets worker targets from the controller's
  `/prometheus/targets?pool=<pool>` HTTP service discovery endpoint using the
  Compose `host.docker.internal` gateway alias. It scrapes each worker's `/metrics`
  and the LB admin `/stats/prometheus` endpoint (substituted with the LB private
  IP when the manager stack starts).

## Firewall rules

Terraform creates narrow ingress rules for the traffic above:

- SSH (22) to the LB and manager from the current admin IP.
- Public 80/443 to the LB only.
- LB 9901 from the manager only (admin and Prometheus scrape).
- LB to manager 18000 (xDS).
- LB to workers 8080-8082 (public listener and health checks).
- Workers to LB 10000 (gateway internal calls).
- Workers to manager 8080 (bootstrap, artifacts, and service preparation).
- Manager to workers 8080-8082 (Prometheus scraping).

Workers have no external IP. Cloud NAT and Cloud Router are created for their
outbound traffic, including apt package installs and Neon database connections.

## Prerequisites

- Git Bash on Windows with `terraform`, `gcloud`, `ssh`, `scp`, `curl`, and `nslookup` or `getent` on PATH.
- `gcloud` authenticated with an account that can manage Compute Engine, service accounts, and project IAM in the project configured in `variables.tf`. The Compute Engine API and IAM API must be enabled.
- SSH private key at `~/.ssh/shortener_gcp` (override with `SHORTENER_SSH_KEY`). The matching public key is in `ssh_keys.pub`.
- Managed PostgreSQL DSN at `~/.config/shortener-gcp/db-url.txt` (override the directory with `SHORTENER_CONFIG_DIR`).
- The admin login file at `~/.config/shortener-gcp/admin.txt` is only printed for convenience. `up.sh` does not create the admin user or run migrations; the existing Neon database already contains the schema and admin.
- Certbot email defaults to `test.dev.072400@gmail.com`; override with `CERTBOT_EMAIL`.
- Docker does not need to be installed locally; it is installed by `startup.sh` on the manager and LB VMs.

On Windows, restrict the private key ACL or OpenSSH rejects it:

    icacls "$HOME\.ssh\shortener_gcp" /inheritance:r /grant:r "$(whoami):R"

## What up.sh does

1. Runs `terraform apply` with SSH restricted to your current public IP.
2. Waits for SSH and the Docker bootstrap on the manager and LB VMs.
3. Uploads git `HEAD` to `/opt/shortener` on the manager.
4. Builds `gateway`, `auth`, `links`, and `controller` binaries in a
   `golang:1.27.5` container and installs the service binaries under
   `/opt/shortener/artifacts/{gateway,auth,links}` and the controller at
   `/opt/shortener/bin/controller`.
5. Renders `observability/prometheus/prometheus.gcp.yml` with the LB private IP
   and writes `observability/prometheus/prometheus.gcp.rendered.yml`.
6. Starts the manager Compose stack (`compose.manager.yaml`) with alert-sink built
   from the repository Dockerfile, then waits for Prometheus, Grafana, and
   Alertmanager health.
7. Writes `/etc/shortener/controller.env` (mode 0600), installs
   `shortener-controller.service`, starts it, and waits for `/healthz` and
   `/readyz` on the manager (up to 10 minutes). The controller creates and
   bootstraps the initial worker VMs while this wait runs.
8. Obtains or reuses a Let's Encrypt RSA certificate for `<lb-ip>.sslip.io` on the
   LB VM, renders `infra/gcp/lb/envoy.yaml`, validates it, and starts Envoy with
   ports 80, 443, 10000, and 9901.
9. Waits for Envoy EDS membership to be healthy for `gateway`, `auth`, and
   `links`, then for public `https://<lb-ip>.sslip.io/healthz`.
10. Prints the public URL and an SSH tunnel command for Grafana, Prometheus,
    Alertmanager, and Envoy admin.

`up.sh` deploys committed files at git `HEAD`. Commit application, LB, pool, and
controller changes before running it. It warns if the working tree is dirty.

## What down.sh does

1. Stops `shortener-controller` on the manager over SSH so it cannot recreate
   workers during teardown.
2. Deletes controller-created worker VMs in the Terraform zone, found by the
   `shortener-managed=true` label and by the `shortener-<pool>-*` name pattern.
3. Runs `terraform destroy` for the LB VM, manager VM, static IP, VPC, subnet,
   router, NAT, firewall rules, service accounts, and IAM bindings.

It keeps the managed Neon database, local credentials, SSH key, and
`infra/gcp/terraform.tfstate`.

## Access when up

The URL and manager IP are printed by `up.sh`. The manager services bind to
loopback on the manager VM and are not exposed to the public internet. Forward
them over SSH from another terminal:

    ssh -i "$HOME/.ssh/shortener_gcp" -N \
      -L 3000:127.0.0.1:3000 \
      -L 9090:127.0.0.1:9090 \
      -L 9093:127.0.0.1:9093 \
      -L 9901:<LB_PRIVATE_IP>:9901 \
      dev@<MANAGER_IP>

- Grafana: http://127.0.0.1:3000 (`admin` / `local-grafana-password`)
- Prometheus: http://127.0.0.1:9090
- Alertmanager: http://127.0.0.1:9093
- Envoy admin: http://127.0.0.1:9901 (forwarded through the manager to the LB)

The controller also exposes `/healthz`, `/readyz`, and `/status` on the manager
without a public listener.

## Configuration files

- `main.tf`, `outputs.tf`, `variables.tf`, `versions.tf`: Terraform resources,
  outputs, and provider configuration.
- `up.sh`, `down.sh`: lifecycle scripts.
- `startup.sh`: first-boot Docker install for manager and LB.
- `shortener-controller.service`: systemd unit. It reads
  `/etc/shortener/controller.env` and runs `/opt/shortener/bin/controller`.
- `infra/gcp/lb/envoy.yaml`: Envoy template with `__MANAGER_IP__` and `__DOMAIN__`
  placeholders, rendered by `up.sh`.
- `infra/gcp/pools.json`: per-service pools, ports, min/max sizes, machine types,
  and autoscaling policy consumed by the controller.
- `compose.manager.yaml` (repo root): manager observability stack. It mounts
  `observability/prometheus/prometheus.gcp.rendered.yml` generated by `up.sh`.
- `observability/prometheus/prometheus.gcp.yml` (repo root): Prometheus template
  using controller HTTP service discovery and `__LB_PRIVATE_IP__` for Envoy.

The controller environment contract is exactly these keys:

    PROJECT_ID, ZONE, REGION, NETWORK_NAME, SUBNETWORK_NAME, WORKER_IMAGE,
    WORKER_SERVICE_ACCOUNT, WORKER_TAG, MANAGER_URL, LB_PRIVATE_IP, DATABASE_URL,
    COOKIE_SECURE, POOLS_CONFIG, ARTIFACTS_DIR, PROMETHEUS_URL, XDS_LISTEN,
    HTTP_LISTEN, XDS_NODE_ID

`COOKIE_SECURE=true`, and the controller serves artifacts from
`/opt/shortener/artifacts`, pool config from `/opt/shortener/infra/gcp/pools.json`,
HTTP on `0.0.0.0:8080`, and xDS on `0.0.0.0:18000`.

## Known limits

- One LB VM is a single point of failure for both public and internal traffic.
  A production HA LB needs a second VM and a failover mechanism for the public
  address; there is no keepalived/VRRP VIP on GCP VPC.
- One manager VM runs the controller and observability. If it is down, existing
  workers keep serving with Envoy's last xDS snapshot, but autoscaling and
  self-healing pause until it returns.
- Worker bootstrap and xDS are plain HTTP/gRPC inside the VPC, protected by
  firewall source tags and the manager's private IP rather than mTLS.
- The controller runs with project-level instance administration. A production
  deployment should narrow IAM further with a custom role if needed.
- Certificate renewal is manual; certbot is invoked by `up.sh` only when the
  certificate is missing.
- Autoscaling needs at least the minimum endpoints from each pool before the
  controller reports ready. Availability under a single failed worker depends on
  the pool's `min` value; set it to 2 or more when testing HA behavior.

## Local development

The single-VM Compose deployment (`compose.yaml`) remains for local
development. It is not used by `up.sh` or `down.sh`; the GCP topology uses the
controller-managed worker pools instead.
