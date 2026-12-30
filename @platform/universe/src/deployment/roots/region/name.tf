# answer each managed server at its one-label name, and the region's relay at server 1
locals {
  host  = "${var.machine}--platform.destack.computer"
  relay = "relay-${var.region}.destack.computer"
  hosts = {
    for index, ip in module.region.server_public_ips :
    (index == 0 ? local.host : "${var.machine}-${index + 1}--platform.destack.computer") => ip
  }
  records = merge(local.hosts, { (local.relay) = module.region.server_public_ip })
}

data "cloudflare_zone" "computer" {
  filter = {
    name = "destack.computer"
  }
}

resource "cloudflare_dns_record" "name" {
  for_each = local.records
  zone_id  = data.cloudflare_zone.computer.zone_id
  name     = each.key
  type     = "A"
  content  = each.value
  proxied  = true
  ttl      = 1
}
