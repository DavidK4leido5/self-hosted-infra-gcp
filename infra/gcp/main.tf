locals {
  prefix         = "shortener"
  lb_tag         = "shortener-lb"
  manager_tag    = "shortener-manager"
  worker_tag     = "shortener-worker"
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

resource "google_compute_address" "lb" {
  name   = "${local.prefix}-lb-ip"
  region = var.region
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
  display_name = "Shortener service workers"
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

resource "google_compute_firewall" "ssh" {
  name          = "${local.prefix}-allow-ssh"
  network       = google_compute_network.vpc.id
  direction     = "INGRESS"
  source_ranges = var.ssh_source_ranges
  target_tags   = [local.lb_tag, local.manager_tag]

  allow {
    protocol = "tcp"
    ports    = ["22"]
  }
}

resource "google_compute_firewall" "web" {
  name          = "${local.prefix}-allow-web"
  network       = google_compute_network.vpc.id
  direction     = "INGRESS"
  source_ranges = ["0.0.0.0/0"]
  target_tags   = [local.lb_tag]

  allow {
    protocol = "tcp"
    ports    = ["80", "443"]
  }
}

resource "google_compute_firewall" "manager_to_lb_admin" {
  name        = "${local.prefix}-manager-to-lb-admin"
  network     = google_compute_network.vpc.id
  direction   = "INGRESS"
  source_tags = [local.manager_tag]
  target_tags = [local.lb_tag]

  allow {
    protocol = "tcp"
    ports    = ["9901"]
  }
}

resource "google_compute_firewall" "lb_to_manager_xds" {
  name        = "${local.prefix}-lb-to-manager-xds"
  network     = google_compute_network.vpc.id
  direction   = "INGRESS"
  source_tags = [local.lb_tag]
  target_tags = [local.manager_tag]

  allow {
    protocol = "tcp"
    ports    = ["18000"]
  }
}

resource "google_compute_firewall" "lb_to_workers" {
  name        = "${local.prefix}-lb-to-workers"
  network     = google_compute_network.vpc.id
  direction   = "INGRESS"
  source_tags = [local.lb_tag]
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

resource "google_compute_firewall" "workers_to_lb" {
  name        = "${local.prefix}-workers-to-lb"
  network     = google_compute_network.vpc.id
  direction   = "INGRESS"
  source_tags = [local.worker_tag]
  target_tags = [local.lb_tag]

  allow {
    protocol = "tcp"
    ports    = ["10000"]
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

resource "google_compute_instance" "lb" {
  name         = "${local.prefix}-lb"
  machine_type = "e2-micro"
  zone         = var.zone
  tags         = [local.lb_tag]

  boot_disk {
    initialize_params {
      image = data.google_compute_image.ubuntu.self_link
      size  = 10
      type  = "pd-standard"
    }
  }

  network_interface {
    network    = google_compute_network.vpc.id
    subnetwork = google_compute_subnetwork.subnet.id
    access_config {
      nat_ip = google_compute_address.lb.address
    }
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
