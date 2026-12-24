locals {
  prefix         = "shortener"
  ingress_tag    = "shortener-ingress"
  manager_tag    = "shortener-manager"
  worker_tag     = "shortener-worker"
  gateway_tag    = "shortener-gateway"
  auth_tag       = "shortener-auth"
  links_tag      = "shortener-links"
  ingress_zones  = ["${var.region}-b", "${var.region}-c"]
  ssh_keys       = file("${path.module}/ssh_keys.pub")
  startup_script = file("${path.module}/startup.sh")
}

data "google_compute_image" "ubuntu" {
  family  = "ubuntu-2404-lts-amd64"
  project = "ubuntu-os-cloud"
}

resource "google_compute_network" "vpc" {
  name                    = "${local.prefix}-vpc"
  auto_create_subnetworks = false
}

resource "google_compute_subnetwork" "subnet" {
  name          = "${local.prefix}-subnet"
  region        = var.region
  network       = google_compute_network.vpc.id
  ip_cidr_range = "10.42.0.0/24"
}

# Static regional external address used by both NLB forwarding rules.
resource "google_compute_address" "anycast" {
  name         = "${local.prefix}-anycast-ip"
  region       = var.region
  address_type = "EXTERNAL"
  network_tier = "PREMIUM"
}

resource "google_compute_router" "router" {
  name    = "${local.prefix}-router"
  region  = var.region
  network = google_compute_network.vpc.id
}

resource "google_compute_router_nat" "nat" {
  name                               = "${local.prefix}-nat"
  router                             = google_compute_router.router.name
  region                             = var.region
  nat_ip_allocate_option             = "AUTO_ONLY"
  source_subnetwork_ip_ranges_to_nat = "ALL_SUBNETWORKS_ALL_IP_RANGES"
}

resource "google_service_account" "manager" {
  account_id   = "${local.prefix}-manager"
  display_name = "Shortener manager controller"
}

resource "google_service_account" "worker" {
  account_id   = "${local.prefix}-worker"
  display_name = "Shortener ingress and service workers"
}

resource "google_project_iam_member" "manager_instance_admin" {
  project = var.project_id
  role    = "roles/compute.instanceAdmin.v1"
  member  = "serviceAccount:${google_service_account.manager.email}"
}

resource "google_project_iam_member" "manager_service_account_user" {
  project = var.project_id
  role    = "roles/iam.serviceAccountUser"
  member  = "serviceAccount:${google_service_account.manager.email}"
}

resource "google_project_iam_member" "manager_compute_viewer" {
  project = var.project_id
  role    = "roles/compute.viewer"
  member  = "serviceAccount:${google_service_account.manager.email}"
}

# Admin SSH reaches only the manager. Ingress VMs are reached with a jump
# through the manager (manager -> ingress port 22 is allowed below).
resource "google_compute_firewall" "ssh_manager" {
  name          = "${local.prefix}-allow-ssh"
  network       = google_compute_network.vpc.id
  direction     = "INGRESS"
  source_ranges = var.ssh_source_ranges
  target_tags   = [local.manager_tag]

  allow {
    protocol = "tcp"
    ports    = ["22"]
  }
}

# Public ingress and NLB TCP health checks (0.0.0.0/0 also covers Google's
# health check source ranges). Passthrough NLB sends packets to the VMs
# unchanged, so Envoy binds 0.0.0.0 on ports 80 and 443.
resource "google_compute_firewall" "public_ingress" {
  name          = "${local.prefix}-allow-web"
  network       = google_compute_network.vpc.id
  direction     = "INGRESS"
  source_ranges = ["0.0.0.0/0"]
  target_tags   = [local.ingress_tag]

  allow {
    protocol = "tcp"
    ports    = ["80", "443"]
  }
}

resource "google_compute_firewall" "manager_to_ingress_ssh" {
  name        = "${local.prefix}-manager-to-ingress-ssh"
  network     = google_compute_network.vpc.id
  direction   = "INGRESS"
  source_tags = [local.manager_tag]
  target_tags = [local.ingress_tag]

  allow {
    protocol = "tcp"
    ports    = ["22"]
  }
}

resource "google_compute_firewall" "manager_to_ingress_admin" {
  name        = "${local.prefix}-manager-to-ingress-admin"
  network     = google_compute_network.vpc.id
  direction   = "INGRESS"
  source_tags = [local.manager_tag]
  target_tags = [local.ingress_tag]

  allow {
    protocol = "tcp"
    ports    = ["9901"]
  }
}

resource "google_compute_firewall" "ingress_to_manager_xds" {
  name        = "${local.prefix}-ingress-to-manager-xds"
  network     = google_compute_network.vpc.id
  direction   = "INGRESS"
  source_tags = [local.ingress_tag]
  target_tags = [local.manager_tag]

  allow {
    protocol = "tcp"
    ports    = ["18000"]
  }
}

resource "google_compute_firewall" "ingress_to_manager_http" {
  name        = "${local.prefix}-ingress-to-manager-http"
  network     = google_compute_network.vpc.id
  direction   = "INGRESS"
  source_tags = [local.ingress_tag]
  target_tags = [local.manager_tag]

  allow {
    protocol = "tcp"
    ports    = ["8080"]
  }
}

resource "google_compute_firewall" "gateway_to_manager_xds" {
  name        = "${local.prefix}-gateway-to-manager-xds"
  network     = google_compute_network.vpc.id
  direction   = "INGRESS"
  source_tags = [local.gateway_tag]
  target_tags = [local.manager_tag]

  allow {
    protocol = "tcp"
    ports    = ["18000"]
  }
}

resource "google_compute_firewall" "manager_to_workers" {
  name        = "${local.prefix}-manager-to-workers"
  network     = google_compute_network.vpc.id
  direction   = "INGRESS"
  source_tags = [local.manager_tag]
  target_tags = [local.worker_tag]

  allow {
    protocol = "tcp"
    ports    = ["8080", "8081", "8082"]
  }
}

resource "google_compute_firewall" "workers_to_manager" {
  name        = "${local.prefix}-workers-to-manager"
  network     = google_compute_network.vpc.id
  direction   = "INGRESS"
  source_tags = [local.worker_tag]
  target_tags = [local.manager_tag]

  allow {
    protocol = "tcp"
    ports    = ["8080"]
  }
}

resource "google_compute_firewall" "ingress_to_gateway" {
  name        = "${local.prefix}-ingress-to-gateway"
  network     = google_compute_network.vpc.id
  direction   = "INGRESS"
  source_tags = [local.ingress_tag]
  target_tags = [local.gateway_tag]

  allow {
    protocol = "tcp"
    ports    = ["8080"]
  }
}

resource "google_compute_firewall" "gateway_to_services" {
  name        = "${local.prefix}-gateway-to-services"
  network     = google_compute_network.vpc.id
  direction   = "INGRESS"
  source_tags = [local.gateway_tag]
  target_tags = [local.auth_tag, local.links_tag]

  allow {
    protocol = "tcp"
    ports    = ["8081", "8082"]
  }
}

# Two fixed Envoy ingress VMs, one in each of two zones, with no external IP.
# The managed regional NLB is their public anycast frontend.
resource "google_compute_instance" "ingress" {
  count        = 2
  name         = "${local.prefix}-ingress-${count.index + 1}"
  machine_type = "e2-medium"
  zone         = local.ingress_zones[count.index]
  tags         = [local.ingress_tag]
  labels       = { role = "ingress" }

  boot_disk {
    initialize_params {
      image = data.google_compute_image.ubuntu.self_link
      size  = 20
      type  = "pd-standard"
    }
  }

  network_interface {
    network    = google_compute_network.vpc.id
    subnetwork = google_compute_subnetwork.subnet.id
  }

  service_account {
    email  = google_service_account.worker.email
    scopes = ["https://www.googleapis.com/auth/logging.write"]
  }

  metadata = {
    ssh-keys = local.ssh_keys
  }
  metadata_startup_script = local.startup_script

  scheduling {
    automatic_restart   = true
    on_host_maintenance = "MIGRATE"
  }

  # Ingress VMs are private-only; wait for Cloud NAT before first-boot apt.
  depends_on = [google_compute_router_nat.nat]
}

# One unmanaged instance group per ingress zone. These are the backend service
# backends; they belong to the NLB, not the controller worker pools.
resource "google_compute_instance_group" "ingress" {
  count     = 2
  name      = "${local.prefix}-ingress-${count.index + 1}-ig"
  zone      = local.ingress_zones[count.index]
  network   = google_compute_network.vpc.id
  instances = [google_compute_instance.ingress[count.index].self_link]
}

resource "google_compute_region_health_check" "ingress" {
  name                = "${local.prefix}-ingress-hc"
  region              = var.region
  check_interval_sec  = 2
  timeout_sec         = 2
  healthy_threshold   = 1
  unhealthy_threshold = 3

  tcp_health_check {
    port = 80
  }
}

# External passthrough NLB backend service. Protocol TCP and
# load_balancing_scheme EXTERNAL make this a passthrough backend service, not
# a proxy. Destination ports are preserved, so Envoy listens on both 80 and 443.
resource "google_compute_region_backend_service" "ingress" {
  name                  = "${local.prefix}-ingress-backend"
  region                = var.region
  load_balancing_scheme = "EXTERNAL"
  protocol              = "TCP"
  health_checks         = [google_compute_region_health_check.ingress.self_link]

  backend {
    group          = google_compute_instance_group.ingress[0].self_link
    balancing_mode = "CONNECTION"
  }

  backend {
    group          = google_compute_instance_group.ingress[1].self_link
    balancing_mode = "CONNECTION"
  }
}

resource "google_compute_forwarding_rule" "http" {
  name                  = "${local.prefix}-nlb-http"
  region                = var.region
  load_balancing_scheme = "EXTERNAL"
  ip_protocol           = "TCP"
  ip_address            = google_compute_address.anycast.self_link
  ports                 = ["80"]
  network_tier          = "PREMIUM"
  backend_service       = google_compute_region_backend_service.ingress.self_link
}

resource "google_compute_forwarding_rule" "https" {
  name                  = "${local.prefix}-nlb-https"
  region                = var.region
  load_balancing_scheme = "EXTERNAL"
  ip_protocol           = "TCP"
  ip_address            = google_compute_address.anycast.self_link
  ports                 = ["443"]
  network_tier          = "PREMIUM"
  backend_service       = google_compute_region_backend_service.ingress.self_link
}

resource "google_compute_instance" "manager" {
  name         = "${local.prefix}-manager"
  machine_type = "e2-medium"
  zone         = var.zone
  tags         = [local.manager_tag]

  boot_disk {
    initialize_params {
      image = data.google_compute_image.ubuntu.self_link
      size  = 30
      type  = "pd-standard"
    }
  }

  network_interface {
    network    = google_compute_network.vpc.id
    subnetwork = google_compute_subnetwork.subnet.id
    access_config {}
  }

  service_account {
    email  = google_service_account.manager.email
    scopes = ["https://www.googleapis.com/auth/cloud-platform"]
  }

  metadata = {
    ssh-keys = local.ssh_keys
  }
  metadata_startup_script = local.startup_script

  scheduling {
    automatic_restart   = true
    on_host_maintenance = "MIGRATE"
  }

  depends_on = [
    google_project_iam_member.manager_instance_admin,
    google_project_iam_member.manager_service_account_user,
    google_project_iam_member.manager_compute_viewer,
  ]
}
