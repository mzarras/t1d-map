output "site_bucket_name" {
  description = "Private S3 bucket backing the site (served only via CloudFront OAC). Deploy target for `aws s3 sync dist/`. With --delete, exclude run/*, race/* and year/*: the refresh Lambda writes those."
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

output "data_bucket_name" {
  description = "Private S3 bucket holding the raw archive (fit/*.fit + glucose/glucose-history.csv) the map is rebuilt from"
  value       = aws_s3_bucket.data.bucket
}

output "refresh_function_name" {
  description = "Daily refresh Lambda. Invoke manually with: aws lambda invoke --function-name <this> /dev/stdout"
  value       = aws_lambda_function.refresh.function_name
}

output "refresh_log_group" {
  description = "CloudWatch log group for the refresh Lambda — the only monitoring this system has"
  value       = aws_cloudwatch_log_group.refresh.name
}
