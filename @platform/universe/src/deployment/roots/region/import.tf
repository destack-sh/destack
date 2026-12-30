# import existing default routes after moving from inline route blocks to standalone aws_route resources
locals {
  public_route_table_id = {
    eu = "rtb-0de0670c0fe19cc9c"
    us = "rtb-0461f5139daaef840"
  }[var.region]
}

import {
  to = module.region.module.network.aws_route.internet_ipv4
  id = "${local.public_route_table_id}_0.0.0.0/0"
}

import {
  to = module.region.module.network.aws_route.internet_ipv6
  id = "${local.public_route_table_id}_::/0"
}
