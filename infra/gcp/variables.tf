variable "project_id" {
  type    = string
  default = "project-2d24a16b-3593-4dcf-a00"
}

variable "region" {
  type    = string
  default = "asia-southeast1"
}

variable "zone" {
  type    = string
  default = "asia-southeast1-b"
}

variable "ssh_source_ranges" {
  type        = list(string)
  description = "Public IP ranges allowed to reach SSH."
  default     = ["49.148.35.181/32"]
}

variable "access_token" {
  type        = string
  sensitive   = true
  description = "OAuth access token passed via TF_VAR_access_token for this short-lived run."
}
