module "database" {
  source         = "../../modules/database"
  name           = "destack-${var.environment}-universe"
  instance_class = var.database.instance_class
  multi_az       = var.database.multi_az
  major_version  = var.database.major_version
  role           = "universe"
  # TODO #Cleanup: remove the 15 legacy Cloudflare CIDRs once the old rules are retired
  clients = concat([module.network.cidr], data.cloudflare_ip_ranges.cloudflare.ipv4_cidrs)
}

# peer the universe server VPC and the RDS VPC so the server reaches PostgreSQL privately
resource "aws_vpc_peering_connection" "database" {
  vpc_id      = module.network.vpc_id
  peer_vpc_id = module.database.vpc_id
  auto_accept = true
  tags        = { Name = "destack-${var.environment}-universe-to-database" }

  accepter {
    allow_remote_vpc_dns_resolution = true
  }

  requester {
    allow_remote_vpc_dns_resolution = true
  }
}

resource "aws_route" "server_to_database" {
  route_table_id            = module.network.route_table_id
  destination_cidr_block    = module.database.cidr
  vpc_peering_connection_id = aws_vpc_peering_connection.database.id
}

resource "aws_route" "database_to_server" {
  route_table_id            = module.database.route_table_id
  destination_cidr_block    = module.network.cidr
  vpc_peering_connection_id = aws_vpc_peering_connection.database.id
}

# import existing default routes after moving from inline route blocks to standalone aws_route resources
import {
  to = module.network.aws_route.internet_ipv4
  id = "rtb-02a8307cd64107118_0.0.0.0/0"
}

import {
  to = module.network.aws_route.internet_ipv6
  id = "rtb-02a8307cd64107118_::/0"
}

import {
  to = module.database.aws_route.internet_ipv4
  id = "rtb-0dc8f3cb6361643db_0.0.0.0/0"
}
