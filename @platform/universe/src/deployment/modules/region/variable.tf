variable "name" {
  description = "Resource name prefix for this region's server, network and KMS key."
  type        = string
}

variable "bucket_name" {
  description = "Globally unique S3 bucket name for this region's space data and keyring."
  type        = string
}

variable "region" {
  description = "The region code used in KMS encryption context (`region <code>`), such as `eu` or `us`."
  type        = string
}

variable "kms_operators" {
  description = "The roles that create, repolicy, grant and replicate the root key, as ARN patterns."
  type        = list(string)
}

variable "mail_region" {
  description = "The AWS region the global root's SES identity sends from."
  type        = string
}

variable "server_instance_type" {
  description = "The Graviton ARM64 EC2 instance type running the region's server."
  type        = string
  default     = "c8g.large"
}

variable "server_count" {
  description = "Number of managed servers in this region (1 for single-server launch, 2+ for automatic failover)."
  type        = number
  default     = 1

  validation {
    condition     = var.server_count >= 1
    error_message = "server_count must be at least 1"
  }
}

variable "data_volume_gb" {
  description = "The persistent gp3 EBS volume size for the region's server, in GiB."
  type        = number
  default     = 100
}

variable "cloudflare_ipv4_cidrs" {
  description = "Cloudflare edge IPv4 CIDR ranges permitted to reach the server."
  type        = list(string)
}

variable "cloudflare_ipv6_cidrs" {
  description = "Cloudflare edge IPv6 CIDR ranges permitted to reach the server."
  type        = list(string)
}

variable "is_protected" {
  description = "Whether the regional bucket, EBS data volume and KMS alias are protected from destruction."
  type        = bool
  default     = true
}

variable "deletion_window_in_days" {
  description = "KMS key deletion window in days (30 in production, 7 in ephemeral trials)."
  type        = number
  default     = 30
}

variable "shutdown_after_hours" {
  description = "Optional automatic instance termination timeout in hours (0 disables it)."
  type        = number
  default     = 0
}

variable "origin_pull_ca_pem" {
  description = "Public PEM certificate of the origin pull CA installed at /etc/destack/cloudflare-origin-pull-ca.pem."
  type        = string
}
