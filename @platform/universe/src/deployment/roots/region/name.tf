# answer the managed machine at its one-label name, and the region's relay at its own
locals {
  host  = "${var.machine}--platform.destack.computer"
  relay = "relay-${var.region}.destack.computer"
}

data "cloudflare_zone" "computer" {
  filter = {
    name = "destack.computer"
  }
}

resource "cloudflare_dns_record" "name" {
  for_each = toset([local.host, local.relay])
  zone_id  = data.cloudflare_zone.computer.zone_id
  name     = each.key
  type     = "A"
  content  = module.region.server_public_ip
  proxied  = true
  ttl      = 1
}
