output "role" {
  description = "The role its service connects as: its host, user and password."
  sensitive   = true
  value = {
    host     = aws_db_instance.database.address
    user     = aws_db_instance.database.username
    password = random_password.role.result
  }
}

output "authority" {
  description = "The root certificate of the region's RDS authority the database is pinned to, which clients verify it against."
  value       = file("${path.module}/authority/${data.aws_region.current.region}.pem")
}

output "vpc_id" {
  description = "The VPC identifier of the database network."
  value       = aws_vpc.database.id
}

output "route_table_id" {
  description = "The route table identifier of the database network."
  value       = aws_route_table.database.id
}

output "cidr" {
  description = "The IPv4 CIDR block of the database network."
  value       = aws_vpc.database.cidr_block
}

output "instance_id" {
  description = "The RDS DB instance identifier."
  value       = aws_db_instance.database.identifier
}
