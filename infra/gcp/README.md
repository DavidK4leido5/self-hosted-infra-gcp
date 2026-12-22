# GCP deployment

GCP is billed only while it is up. Keep it torn down unless you are using it.

Run from Git Bash in the repository root:

    bash infra/gcp/up.sh
    # use the https://<ip>.sslip.io URL printed at the end
    bash infra/gcp/down.sh

The current state is torn down. The script validation is recorded as T-032 through
T-036 in docs/testing/TEST-LOG.md.

## What up.sh does

1. Reads your current public IP and allows SSH only from that address.
2. Runs Terraform to create the VPC, subnet, firewall rules, static IP, edge VM,
   and app VM.
3. Waits for cloud-init to finish installing Docker and Docker Compose.
4. Uploads the repository at git HEAD to /opt/shortener on the app VM.
5. Writes /opt/shortener/.env from the saved managed PostgreSQL DSN.
6. Builds and starts the Compose stack (gateway, auth, links, Envoy, Prometheus,
   Grafana, Alertmanager, alert sink), with the build detached so a dropped SSH
   connection does not stop it.
7. Builds the autoscaler on the VM and starts the shortener-autoscaler systemd
   service.
8. Waits for the app health endpoint.
9. On the edge VM, requests a Let's Encrypt RSA certificate for the new
   <edge-ip>.sslip.io domain, converts the private key to traditional PEM, renders
   the edge Envoy config, validates it, and starts Envoy.
10. Waits for public HTTPS health and prints the URL.

A cold start took about 15 minutes in validation, mostly the first Docker image
build on the e2-medium app VM. Each up starts on a new VM, so builds start cold
each time.

## What down.sh does

Runs Terraform destroy for the VMs, boot disks, VPC, firewall rules, subnet, and
static IP. It keeps:

- the managed Neon PostgreSQL project and its data
- ~/.config/shortener-gcp/admin.txt and db-url.txt
- ~/.ssh/shortener_gcp and the public keys in ssh_keys.pub
- infra/gcp/terraform.tfstate and the provider cache

Keep terraform.tfstate. Without it, Terraform cannot find the resources it
created.

## Prerequisites

- Git Bash on Windows, with terraform, gcloud, ssh, scp, curl, and nslookup on PATH
- gcloud logged in to the project in variables.tf and the Compute Engine API enabled
- the SSH key at ~/.ssh/shortener_gcp (override with SHORTENER_SSH_KEY)
- the managed PostgreSQL DSN at ~/.config/shortener-gcp/db-url.txt
- the admin login at ~/.config/shortener-gcp/admin.txt

On Windows the private key needs an ACL that allows only your user, otherwise
OpenSSH rejects it:

    icacls "$HOME\.ssh\shortener_gcp" /inheritance:r /grant:r "$(whoami):R"

up.sh deploys tracked files at git HEAD. Commit application changes before
running it. It does not apply migrations or create the admin user; the Neon
database persists across up/down cycles and already contains the schema and
admin. If you point db-url.txt at a fresh database, apply the SQL in migrations/
and create an admin with cmd/adduser first.

## Domains and certificates

The static IP is released by down.sh, so the next up.sh gets a new IP and a new
https://<ip>.sslip.io domain. up.sh requests a new certificate for that domain.
The Let's Encrypt email defaults to test.dev.072400@gmail.com; override with
CERTBOT_EMAIL.

Certbot's default key was rejected by Envoy in the first deployment, so up.sh
requests an RSA certificate and converts it to traditional PEM for Envoy. The
certbot private key is root-only, and the Envoy image drops to its envoy user
when started as root, so the edge container runs with ENVOY_UID=0. A tighter
setup would copy the key to an envoy-owned file. Automatic certificate renewal
is not configured.

## Access when up

The URL and app external IP are printed by up.sh. To reach Grafana, Prometheus,
or Envoy admin, use an SSH tunnel to the app VM:

    APP_IP="$(terraform -chdir=infra/gcp output -raw app_external_ip)"
    ssh -i ~/.ssh/shortener_gcp -L 3000:127.0.0.1:3000 -L 9090:127.0.0.1:9090 \
      -L 9901:127.0.0.1:9901 dev@$APP_IP

Grafana credentials are admin / local-grafana-password. The public app URL is
the only service exposed by the edge firewall; Grafana, Prometheus, Alertmanager,
and Envoy admin bind to 127.0.0.1 on the app VM.

## Files

- up.sh and down.sh: lifecycle scripts
- main.tf, variables.tf, versions.tf, outputs.tf: GCP resources
- startup.sh: installs docker.io and docker-compose-v2 on first boot
- ssh_keys.pub: public keys placed in instance metadata
- shortener-autoscaler.service: systemd unit for the app VM
- edge/envoy.yaml: edge Envoy template with __APP_IP__ and __DOMAIN__ placeholders

Terraform state and the provider cache are gitignored. The provider selected at
deployment time was hashicorp/google 8.12.0.

## Known limits

- One edge VM and one app VM. There is no edge failover or VM-level autoscaling;
  the autoscaler scales containers on the app VM.
- Edge-to-app traffic is plain HTTP inside the VPC, not mTLS.
- No automatic certificate renewal.
- Neon is the managed PostgreSQL provider in this deployment because no Aiven
  credentials were available. Aiven remains a DSN change plus migration away.
- A database outage can make a redirect wait through Envoy's retry budget (about
  13 seconds, T-026) before returning 504.
