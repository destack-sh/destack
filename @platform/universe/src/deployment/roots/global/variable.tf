variable "account_id" {
  description = "Cloudflare account containing the global infrastructure."
  type        = string
}

variable "aws_region" {
  description = "AWS region sending Destack mail through SES."
  type        = string
  default     = "eu-central-1"
}

variable "dmarc_report_address" {
  description = "Address receiving aggregate DMARC reports for destack.app."
  type        = string
  validation {
    condition     = can(regex("^[^@\\s]+@[^@\\s]+$", var.dmarc_report_address))
    error_message = "Use one mail address."
  }
}

variable "mail_region" {
  description = "The region SES sends the platform's mail from."
  type        = string
}

variable "edge_origin" {
  description = "Public IPv4 address of the default edge server (EU region server) answering destack.app and wildcards; empty keeps placeholder AAAA 100::."
  type        = string
  default     = ""
}

variable "edge_balancer" {
  description = "Optional Cloudflare Load Balancer hostname (CNAME); when set, destack.app, *.destack.space, and *.destack.computer all route through it."
  type        = string
  default     = ""
}

variable "universe_origin" {
  description = "Public IPv4 address of the universe server in Zurich for universe.destack.app."
  type        = string
}

variable "origin_pull_certificate" {
  description = "PEM client certificate for per-zone custom Authenticated Origin Pulls."
  type        = string
}

variable "origin_pull_private_key" {
  description = "PEM private key for per-zone custom Authenticated Origin Pulls."
  type        = string
  sensitive   = true
}
