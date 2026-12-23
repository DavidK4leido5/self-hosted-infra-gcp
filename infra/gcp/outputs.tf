output "lb_ip" {
  description = "Static external IP address of the Envoy load balancer VM."
  value       = google_compute_address.lb.address
}

output "lb_private_ip" {
  description = "Private IP address of the load balancer VM on the deployment VPC."
  value       = google_compute_instance.lb.network_interface[0].network_ip
}

output "lb_domain" {
  description = "sslip.io hostname for the load balancer's static external IP."
  value       = "${google_compute_address.lb.address}.sslip.io"
}

output "manager_ip" {
  description = "Ephemeral external IP address used to SSH to the manager VM."
  value       = google_compute_instance.manager.network_interface[0].access_config[0].nat_ip
}

output "manager_private_ip" {
  description = "Private IP address of the manager VM on the deployment VPC."
  value       = google_compute_instance.manager.network_interface[0].network_ip
}

output "project_id" {
  description = "GCP project id used by the controller."
  value       = var.project_id
}

output "region" {
  description = "GCP region for the VPC, subnet, router, and NAT."
  value       = var.region
}

output "zone" {
  description = "GCP zone for the manager, load balancer, and worker VMs."
  value       = var.zone
}

output "network_name" {
  description = "VPC network name for controller-created worker VMs."
  value       = google_compute_network.vpc.name
}

output "subnetwork_name" {
  description = "Subnetwork name for controller-created worker VMs."
  value       = google_compute_subnetwork.subnet.name
}

output "worker_image" {
  description = "Stock Ubuntu 24.04 image self_link used by controller-created workers."
  value       = data.google_compute_image.ubuntu.self_link
}

output "manager_sa_email" {
  description = "Service account attached to the manager VM and used by the controller."
  value       = google_service_account.manager.email
}

output "worker_sa_email" {
  description = "No-role service account attached to the load balancer and worker VMs."
  value       = google_service_account.worker.email
}

output "worker_tag" {
  description = "Network tag applied to controller-created worker VMs for firewall rules."
  value       = local.worker_tag
}
