# GCP deployment

The current deployment is live at https://34.142.155.78.sslip.io.

Terraform creates a VPC, firewall rules, a static external IP, one e2-micro edge
VM, and one e2-medium app VM in asia-southeast1-b. The edge VM terminates TLS
with a Let's Encrypt certificate and proxies to the app VM's Envoy on port 8080.
The app VM runs the same Docker Compose stack as local: gateway, auth, links,
Envoy, Prometheus, Alertmanager, Grafana, and the webhook alert sink. The
autoscaler runs there as a systemd service. PostgreSQL is Neon (managed,
aws-ap-southeast-1) in the current deployment because no Aiven credentials were
available; Aiven remains a DSN change away.

## Files

- main.tf, variables.tf, versions.tf, outputs.tf: GCP network, firewall, VMs, static IP.
- startup.sh: installs docker.io and docker-compose-v2 on boot.
- ssh_keys.pub: public SSH keys placed in instance metadata (private keys stay outside the repo).
- shortener-autoscaler.service: systemd unit for the app VM.
- edge/envoy.yaml: TLS edge Envoy template. Replace __APP_IP__ and __DOMAIN__.

## Terraform

The provider uses a short-lived OAuth access token (do not put it in tfvars):

    cd infra/gcp
    export TF_VAR_access_token="$(gcloud auth print-access-token)"
    terraform init
    terraform plan
    terraform apply

Terraform state and the provider cache stay local and are gitignored. Terraform
init selected google provider 8.12.0 when this was deployed.

Outputs from the current apply:

    edge_ip         = 34.142.155.78
    edge_domain     = 34.142.155.78.sslip.io
    app_private_ip  = 10.42.0.4
    app_external_ip = 34.87.11.58
    zone            = asia-southeast1-b

SSH uses the dedicated key ~/.ssh/shortener_gcp (public half is in ssh_keys.pub).
On Windows the private key must have an ACL that allows only the current user
(icacls <key> /inheritance:r /grant:r "<user>:R"), otherwise OpenSSH rejects it.

    ssh -i ~/.ssh/shortener_gcp dev@34.142.155.78
    ssh -i ~/.ssh/shortener_gcp dev@34.87.11.58

## App VM

The repository is extracted to /opt/shortener. Its .env is not committed; it
contains:

    POSTGRES_USER=shortener
    POSTGRES_PASSWORD=shortener-local-password
    POSTGRES_DB=shortener
    DATABASE_URL=<managed PostgreSQL DSN>
    COMPOSE_DATABASE_URL=<same managed PostgreSQL DSN>
    COOKIE_SECURE=true
    EDGE_BIND=0.0.0.0

The local db container still starts because it is part of the Compose file, but
auth and links use COMPOSE_DATABASE_URL, which points at managed PostgreSQL.
On the app VM:

    cd /opt/shortener
    sudo docker compose up -d --build

Migrations were applied to Neon with psql from the postgres:17 image, and the
admin row was created with:

    DATABASE_URL=<DSN> ADMIN_EMAIL=... ADMIN_PASSWORD=... go run ./cmd/adduser

Build the autoscaler on the VM with the same Go image as the Dockerfile and
install the unit:

    sudo docker run --rm -v /opt/shortener:/src -w /src -v /opt/shortener/bin:/out golang:1.27.5 \
      sh -c 'CGO_ENABLED=0 go build -o /out/autoscaler ./cmd/autoscaler'
    sudo cp /opt/shortener/infra/gcp/shortener-autoscaler.service /etc/systemd/system/
    sudo systemctl daemon-reload
    sudo systemctl enable --now shortener-autoscaler

Grafana, Prometheus, Alertmanager, and Envoy admin listen on 127.0.0.1 on the app
VM. Reach them with an SSH tunnel:

    ssh -i ~/.ssh/shortener_gcp -L 3000:127.0.0.1:3000 -L 9090:127.0.0.1:9090 \
      -L 9901:127.0.0.1:9901 dev@34.87.11.58

## Edge VM

The edge VM runs Docker and a single Envoy container. Certbot issued the
certificate for 34.142.155.78.sslip.io. Certbot's default key caused Envoy to
reject the key, so an RSA certificate was requested and the key converted to
traditional PEM:

    sudo docker run --rm -p 80:80 -v /etc/letsencrypt:/etc/letsencrypt \
      -v /var/lib/letsencrypt:/var/lib/letsencrypt certbot/certbot certonly \
      --standalone --non-interactive --agree-tos \
      --email <email> --cert-name 34.142.155.78.sslip.io \
      -d 34.142.155.78.sslip.io --key-type rsa --rsa-key-size 2048 --force-renewal
    sudo docker run --rm --entrypoint sh -v /etc/letsencrypt:/etc/letsencrypt certbot/certbot \
      -c 'openssl pkey -in /etc/letsencrypt/live/34.142.155.78.sslip.io/privkey.pem -traditional \
          -out /etc/letsencrypt/live/34.142.155.78.sslip.io/privkey-rsa.pem'

The image entrypoint drops to the envoy user when started as root unless
ENVOY_UID=0 is set. The certbot key is root-only, so the current deployment runs
the edge Envoy with ENVOY_UID=0 (root) to read it. A tighter setup would copy the
key to an envoy-owned file.

    sudo docker run -d --name shortener-edge --restart unless-stopped --user 0:0 -e ENVOY_UID=0 \
      -p 80:80 -p 443:443 -p 127.0.0.1:9901:9901 \
      -v /opt/shortener-edge/envoy.yaml:/etc/envoy/envoy.yaml:ro \
      -v /etc/letsencrypt:/etc/letsencrypt:ro envoyproxy/envoy:v1.39.6 \
      -c /etc/envoy/envoy.yaml --log-level info

The certificate expires 2027-03-22. Automatic renewal is not configured.

## Validation

- T-028: first GCP smoke attempt failed because the test script sent a malformed
  login body (401); fixed and retested as T-029.
- T-029: HTTPS health, HTTP-to-HTTPS redirect, login, create, redirect through
  the public domain all passed with a verified certificate (ssl_verify_result=0).
- T-030: k6 baseline 10 requests/second, 201 requests, 0% failures, p95 81.7ms.
- T-031: k6 ramp 5 to 120 requests/second; 8524 requests, 0% failures, p95
  75.6ms; autoscaler scaled gateway 1 -> 2 -> 4 and links 1 -> 3 -> 4, then
  down to 1 each. Final containers and Envoy membership show one replica each.

## Known limits of this deployment

- One edge VM and one app VM, no edge failover or VM-level autoscaling. The
  autoscaler scales containers on the app VM. Local drills validated replica
  kill/reconcile and fail-closed auth; the edge's single-instance design is the
  main availability gap.
- No internal mTLS between edge and app; the link is inside the VPC.
- No automated certificate renewal.
- A managed PostgreSQL provider is used (Neon now, Aiven as originally planned).
- The state is local; keep infra/gcp/terraform.tfstate to destroy.

## Clean up

    cd infra/gcp
    export TF_VAR_access_token="$(gcloud auth print-access-token)"
    terraform destroy
