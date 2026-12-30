output "vpc_id" {
  description = "The VPC identifier."
  value       = aws_vpc.main.id
}

output "subnet_ids" {
  description = "The public subnet identifiers across availability zones."
  value       = aws_subnet.public[*].id
}

output "security_group_id" {
  description = "The security group attached to servers in this network."
  value       = aws_security_group.server.id
}

output "cidr" {
  description = "The IPv4 CIDR block of the VPC."
  value       = aws_vpc.main.cidr_block
}

output "route_table_id" {
  description = "The public route table identifier of the VPC."
  value       = aws_route_table.public.id
}
