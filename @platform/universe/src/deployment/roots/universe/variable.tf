variable "environment" {
  description = "Deployment environment."
  type        = string

  validation {
    condition     = var.environment == "production"
    error_message = "Choose production."
  }
}

variable "database" {
  description = "The universe's PostgreSQL instance."
  type = object({
    instance_class = string
    multi_az       = bool
    major_version  = string
  })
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
  description = "The Graviton ARM64 EC2 instance type running the universe server."
  type        = string
  default     = "t4g.small"
}

variable "data_volume_gb" {
  description = "The persistent gp3 EBS volume size for the universe server, in GiB."
  type        = number
  default     = 20
}

variable "alarm_email" {
  description = "Operator email subscribed to CloudWatch alarm notifications."
  type        = string
}

variable "origin_pull_ca_pem" {
  description = "Public PEM certificate of the origin pull CA installed at /etc/destack/cloudflare-origin-pull-ca.pem."
  type        = string
}
