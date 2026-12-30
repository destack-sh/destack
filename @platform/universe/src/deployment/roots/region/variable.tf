variable "environment" {
  description = "Deployment environment."
  type        = string
  validation {
    condition     = var.environment == "production"
    error_message = "Choose production."
  }
}

variable "region" {
  description = "The region's code, which is also its storage jurisdiction."
  type        = string
  validation {
    condition     = contains(["eu", "us"], var.region)
    error_message = "Choose eu or us."
  }
}

variable "machine" {
  description = "The name of the region's managed machine, one label of the platform account's machines."
  type        = string
  validation {
    condition     = can(regex("^[a-z0-9]([a-z0-9-]*[a-z0-9])?$", var.machine)) && !strcontains(var.machine, "--")
    error_message = "A machine name is a DNS label without --."
  }
}

variable "kms_operators" {
  description = "The roles that create, repolicy, grant and replicate the root key, as ARN patterns."
  type        = list(string)
}

variable "mail_region" {
  description = "The region the global root's SES identity sends from."
  type        = string
}

variable "server_instance_type" {
  description = "The Graviton ARM64 EC2 instance type running the region's machine server."
  type        = string
  default     = "c8g.large"
}

variable "server_count" {
  description = "Number of managed machine servers in this region (1 for launch, 2+ for automatic failover)."
  type        = number
  default     = 1
}

variable "data_volume_gb" {
  description = "The persistent gp3 EBS volume size for the region's machine server, in GiB."
  type        = number
  default     = 100
}

variable "alarm_email" {
  description = "Operator email subscribed to CloudWatch alarm notifications."
  type        = string
}

variable "origin_pull_ca_pem" {
  description = "Public PEM certificate of the origin pull CA installed at /etc/destack/cloudflare-origin-pull-ca.pem."
  type        = string
}
