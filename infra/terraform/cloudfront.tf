# -----------------------------------------------------------------------------
# t1dmap.com + www.t1dmap.com — CloudFront in front of the private site bucket,
# via Origin Access Control. The bucket is never public; only this distribution
# can read it.
# -----------------------------------------------------------------------------

locals {
  site_origin_id = "s3-${local.site_bucket_name}"
}

# ---------------------------------------------------------------------------
# ACM certificate covering both names. CloudFront viewer certificates must live
# in us-east-1; the single provider is already us-east-1, so no aliased provider
# is needed.
# ---------------------------------------------------------------------------

resource "aws_acm_certificate" "site" {
  domain_name               = var.domain
  subject_alternative_names = [var.www_domain]
  validation_method         = "DNS"

  tags = {
    Name = var.domain
  }

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_route53_record" "cert_validation" {
  # Keyed by domain_name, not by index: ACM sometimes returns the validation
  # options in a different order between plans, and an index key would churn.
  for_each = {
    for dvo in aws_acm_certificate.site.domain_validation_options : dvo.domain_name => {
      name   = dvo.resource_record_name
      type   = dvo.resource_record_type
      record = dvo.resource_record_value
    }
  }

  zone_id         = data.aws_route53_zone.main.zone_id
  name            = each.value.name
  type            = each.value.type
  ttl             = 60
  records         = [each.value.record]
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "site" {
  certificate_arn         = aws_acm_certificate.site.arn
  validation_record_fqdns = [for r in aws_route53_record.cert_validation : r.fqdn]
}

# ---------------------------------------------------------------------------
# Cache policies.
#
# Two behaviours because the site mixes an immutable shell with refreshable data:
#   data/* -> 300s. runs.geojson / glucose-points.geojson / stats.json are
#             rewritten in place under stable filenames when the data is
#             refreshed, so the TTL is the entire staleness budget.
#   default -> 3600s for index.html and the icons. assets/* is content-hashed by
#             Vite (index-<hash>.js), so a new build is a new URL and its TTL is
#             irrelevant — no invalidation needed for code, only for data.
# ---------------------------------------------------------------------------

resource "aws_cloudfront_cache_policy" "data" {
  name        = "${local.name}-data"
  comment     = "Short TTL for the refreshable GeoJSON/stats feeds"
  min_ttl     = 0
  default_ttl = var.data_ttl_seconds
  max_ttl     = var.data_ttl_seconds * 2

  parameters_in_cache_key_and_forwarded_to_origin {
    enable_accept_encoding_gzip   = true
    enable_accept_encoding_brotli = true

    cookies_config {
      cookie_behavior = "none"
    }

    headers_config {
      header_behavior = "none"
    }

    query_strings_config {
      query_string_behavior = "none"
    }
  }
}

resource "aws_cloudfront_cache_policy" "static" {
  name        = "${local.name}-static"
  comment     = "Default TTL for the site shell and hashed assets"
  min_ttl     = 0
  default_ttl = var.static_ttl_seconds
  max_ttl     = 86400

  parameters_in_cache_key_and_forwarded_to_origin {
    enable_accept_encoding_gzip   = true
    enable_accept_encoding_brotli = true

    cookies_config {
      cookie_behavior = "none"
    }

    headers_config {
      header_behavior = "none"
    }

    query_strings_config {
      query_string_behavior = "none"
    }
  }
}

# ---------------------------------------------------------------------------
# Security headers. The content security policy lives in ../csp.txt so that
# `npm run preview` serves the built site under the same rules: a new map or
# font provider has to be added there, and shows up as a blocked request first.
# ---------------------------------------------------------------------------

resource "aws_cloudfront_response_headers_policy" "site" {
  name    = "${local.name}-security"
  comment = "Security headers for the site"

  security_headers_config {
    content_security_policy {
      content_security_policy = trimspace(file("${path.module}/../csp.txt"))
      override                = true
    }
    strict_transport_security {
      access_control_max_age_sec = 31536000
      override                   = true
    }
    content_type_options {
      override = true
    }
    frame_options {
      frame_option = "DENY"
      override     = true
    }
    referrer_policy {
      referrer_policy = "strict-origin-when-cross-origin"
      override        = true
    }
  }
}

# ---------------------------------------------------------------------------
# Distribution
#
# No custom_error_response mapping 403/404 -> /index.html: this is a single-page
# map, not a client-side router, so a missing path is a genuine 404 and should
# say so rather than silently rendering the map.
# ---------------------------------------------------------------------------

resource "aws_cloudfront_origin_access_control" "site" {
  name                              = "${local.name}-site-oac"
  description                       = "OAC for the T1D Map site S3 origin"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

resource "aws_cloudfront_distribution" "site" {
  enabled             = true
  is_ipv6_enabled     = true
  http_version        = "http2"
  comment             = "T1D Map static site"
  default_root_object = "index.html"

  # US/Canada/Europe edges only — the cheapest price class by a wide margin.
  price_class = "PriceClass_100"
  aliases     = local.site_aliases

  origin {
    domain_name              = aws_s3_bucket.site.bucket_regional_domain_name
    origin_id                = local.site_origin_id
    origin_access_control_id = aws_cloudfront_origin_access_control.site.id
  }

  default_cache_behavior {
    allowed_methods        = ["GET", "HEAD"]
    cached_methods         = ["GET", "HEAD"]
    target_origin_id       = local.site_origin_id
    viewer_protocol_policy = "redirect-to-https"
    compress               = true # GeoJSON compresses ~10x; also cuts egress cost
    cache_policy_id        = aws_cloudfront_cache_policy.static.id

    response_headers_policy_id = aws_cloudfront_response_headers_policy.site.id
  }

  ordered_cache_behavior {
    path_pattern           = "data/*"
    allowed_methods        = ["GET", "HEAD"]
    cached_methods         = ["GET", "HEAD"]
    target_origin_id       = local.site_origin_id
    viewer_protocol_policy = "redirect-to-https"
    compress               = true
    cache_policy_id        = aws_cloudfront_cache_policy.data.id

    response_headers_policy_id = aws_cloudfront_response_headers_policy.site.id
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    acm_certificate_arn      = aws_acm_certificate_validation.site.certificate_arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }

  tags = {
    Name = var.domain
  }
}

# ---------------------------------------------------------------------------
# Bucket policy: read-only, scoped to THIS distribution via AWS:SourceArn.
# Without that condition any CloudFront distribution in the account could read
# the bucket.
#
# ListBucket is granted alongside GetObject so that a missing key answers
# NoSuchKey (404) instead of AccessDenied (403): S3 only admits that an object
# is absent to a caller allowed to list the bucket. It exposes no more than the
# site already serves — the grantee is this distribution alone.
# ---------------------------------------------------------------------------

data "aws_iam_policy_document" "site_bucket" {
  statement {
    sid       = "AllowCloudFrontOACRead"
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.site.arn}/*"]

    principals {
      type        = "Service"
      identifiers = ["cloudfront.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "AWS:SourceArn"
      values   = [aws_cloudfront_distribution.site.arn]
    }
  }

  statement {
    sid       = "AllowCloudFrontOACList"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.site.arn]

    principals {
      type        = "Service"
      identifiers = ["cloudfront.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "AWS:SourceArn"
      values   = [aws_cloudfront_distribution.site.arn]
    }
  }
}

resource "aws_s3_bucket_policy" "site" {
  bucket = aws_s3_bucket.site.id
  policy = data.aws_iam_policy_document.site_bucket.json

  depends_on = [aws_s3_bucket_public_access_block.site]
}

# ---------------------------------------------------------------------------
# DNS: alias A + AAAA for the apex and for www, both at the distribution.
# ---------------------------------------------------------------------------

resource "aws_route53_record" "apex_a" {
  zone_id = data.aws_route53_zone.main.zone_id
  name    = var.domain
  type    = "A"

  alias {
    name                   = aws_cloudfront_distribution.site.domain_name
    zone_id                = aws_cloudfront_distribution.site.hosted_zone_id
    evaluate_target_health = false
  }
}

resource "aws_route53_record" "apex_aaaa" {
  zone_id = data.aws_route53_zone.main.zone_id
  name    = var.domain
  type    = "AAAA"

  alias {
    name                   = aws_cloudfront_distribution.site.domain_name
    zone_id                = aws_cloudfront_distribution.site.hosted_zone_id
    evaluate_target_health = false
  }
}

resource "aws_route53_record" "www_a" {
  zone_id = data.aws_route53_zone.main.zone_id
  name    = var.www_domain
  type    = "A"

  alias {
    name                   = aws_cloudfront_distribution.site.domain_name
    zone_id                = aws_cloudfront_distribution.site.hosted_zone_id
    evaluate_target_health = false
  }
}

resource "aws_route53_record" "www_aaaa" {
  zone_id = data.aws_route53_zone.main.zone_id
  name    = var.www_domain
  type    = "AAAA"

  alias {
    name                   = aws_cloudfront_distribution.site.domain_name
    zone_id                = aws_cloudfront_distribution.site.hosted_zone_id
    evaluate_target_health = false
  }
}
