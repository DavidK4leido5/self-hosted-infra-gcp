output "edge_ip" {
  value = google_compute_address.edge.address
}

output "edge_domain" {
  value = "${google_compute_address.edge.address}.sslip.io"
}

output "app_private_ip" {
  value = google_compute_instance.app.network_interface[0].network_ip
}

output "app_external_ip" {
  value = google_compute_instance.app.network_interface[0].access_config[0].nat_ip
}

output "zone" {
  value = var.zone
}

output "project_id" {
  value = var.project_id
}
