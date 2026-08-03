output "site_bucket_name" {
  description = "Private S3 bucket backing the site (served only via CloudFront OAC). Deploy target for `aws s3 sync dist/`."
  value       = aws_s3_bucket.site.bucket
}

output "cloudfront_distribution_id" {
  description = "CloudFront distribution ID (for invalidations after a data refresh)"
  value       = aws_cloudfront_distribution.site.id
}

output "cloudfront_domain_name" {
  description = "CloudFront distribution domain (what the t1dmap.com alias records point at)"
  value       = aws_cloudfront_distribution.site.domain_name
}

output "site_url" {
  description = "Public site URL"
  value       = "https://${var.domain}"
}
