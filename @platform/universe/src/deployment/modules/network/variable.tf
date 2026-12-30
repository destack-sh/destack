variable "name" {
  description = "The prefix naming this network's VPC, subnets and security group."
  type        = string
}

variable "cidr" {
  description = "The IPv4 CIDR block of the VPC."
  type        = string
  default     = "10.10.0.0/16"
}

variable "cloudflare_ipv4_cidrs" {
  description = "Cloudflare IPv4 edge CIDRs allowed to reach the server's HTTPS port."
  type        = list(string)
}

variable "cloudflare_ipv6_cidrs" {
  description = "Cloudflare IPv6 edge CIDRs allowed to reach the server's HTTPS port."
  type        = list(string)
}

variable "port" {
  description = "The port the server listens on behind Cloudflare."
  type        = number
  default     = 443
}
