locals {
  prefix         = "shortener"
  edge_tag       = "shortener-edge"
  app_tag        = "shortener-app"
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

resource "google_compute_address" "edge" {
  name   = "${local.prefix}-edge-ip"
  region = var.region
}

resource "google_compute_firewall" "ssh" {
  name          = "${local.prefix}-allow-ssh"
  network       = google_compute_network.vpc.id
  direction     = "INGRESS"
  source_ranges = var.ssh_source_ranges
  target_tags   = [local.edge_tag, local.app_tag]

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
  target_tags   = [local.edge_tag]

  allow {
    protocol = "tcp"
    ports    = ["80", "443"]
  }
}

resource "google_compute_firewall" "edge_to_app" {
  name        = "${local.prefix}-edge-to-app"
  network     = google_compute_network.vpc.id
  direction   = "INGRESS"
  source_tags = [local.edge_tag]
  target_tags = [local.app_tag]

  allow {
    protocol = "tcp"
    ports    = ["8080"]
  }
}

resource "google_compute_instance" "edge" {
  name         = "${local.prefix}-edge"
  machine_type = "e2-micro"
  zone         = var.zone
  tags         = [local.edge_tag]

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
      nat_ip = google_compute_address.edge.address
    }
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

resource "google_compute_instance" "app" {
  name         = "${local.prefix}-app"
  machine_type = "e2-medium"
  zone         = var.zone
  tags         = [local.app_tag]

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

  metadata = {
    ssh-keys = local.ssh_keys
  }
  metadata_startup_script = local.startup_script

  scheduling {
    automatic_restart   = true
    on_host_maintenance = "MIGRATE"
  }
}
