# -----------------------------------------------------------------------------
# The daily refresh Lambda: pull new COROS runs and Nightscout entries into the
# data bucket, rebake the map data from the whole archive, publish to the site
# bucket, invalidate data/*.
#
# NO VPC CONFIGURATION — deliberate, and load-bearing for the budget:
#   Everything this function talks to is public HTTPS (COROS, Nightscout,
#   Nominatim) or a regional AWS endpoint (S3, Secrets Manager, CloudFront,
#   CloudWatch). Attaching it to a VPC would strand it without egress, and the
#   fix would be a NAT gateway at ~$32/month — many times the entire cost of
#   this site, for zero security or functional benefit. A NAT gateway is
#   explicitly forbidden in this stack. Do not add vpc_config here.
#
# The code is bundled OUTSIDE Terraform:
#
#   npm install                                    # in the repo root
#   cd ../lambda && npm install && npm run build   # -> ../lambda/dist/
#   terraform apply
#
# archive_file below zips whatever is in that dist/ directory, so a stale bundle
# deploys silently — build first.
# -----------------------------------------------------------------------------

data "archive_file" "refresh" {
  type        = "zip"
  source_dir  = "${path.module}/../lambda/dist"
  output_path = "${path.module}/.terraform/t1dmap-refresh.zip"
}

# Created explicitly so retention is bounded — Lambda's implicit log group
# defaults to "never expire", and these logs are the only monitoring this
# system has.
resource "aws_cloudwatch_log_group" "refresh" {
  name              = "/aws/lambda/${local.name}-refresh"
  retention_in_days = var.log_retention_days
}

resource "aws_lambda_function" "refresh" {
  function_name = "${local.name}-refresh"
  description   = "Daily: pull new COROS + Nightscout data, rebake the map data, publish to ${var.domain}"
  role          = aws_iam_role.refresh.arn

  filename         = data.archive_file.refresh.output_path
  source_code_hash = data.archive_file.refresh.output_base64sha256
  runtime          = "nodejs22.x"
  handler          = "handler.handler"

  # Graviton: cheaper per GB-second, and the AWS SDK comes from the runtime.
  # Not architecture-agnostic: ../lambda/build.mjs installs the arm64 build of
  # @napi-rs/canvas, which draws the link preview pictures.
  architectures = ["arm64"]

  # Measured: the bake peaks around 450MB resident on the current 93 runs +
  # ~76k glucose readings, most of it the multi-megabyte GeoJSON strings held
  # while they serialize. 2048MB leaves roughly 4x headroom for a few more
  # years of data — and since Lambda scales CPU with memory, the larger size
  # actually costs less per run than 1024MB would, because it finishes sooner.
  memory_size = 2048

  # A normal run finishes in well under a minute. The budget covers the two slow
  # paths: reverse-geocoding six spots at Nominatim's ~1 req/s courtesy limit,
  # and a catch-up run pausing 3s between COROS FIT downloads.
  timeout = 300

  environment {
    variables = {
      DATA_BUCKET      = aws_s3_bucket.data.bucket
      SITE_BUCKET      = aws_s3_bucket.site.bucket
      DISTRIBUTION_ID  = aws_cloudfront_distribution.site.id
      COROS_SECRET_ARN = data.aws_secretsmanager_secret.coros.arn
      NS_SECRET_ARN    = data.aws_secretsmanager_secret.nightscout.arn
      COROS_START_DAY  = var.coros_start_day
      SITE_URL         = "https://${var.domain}"
    }
  }

  tracing_config {
    mode = "PassThrough"
  }

  depends_on = [
    aws_cloudwatch_log_group.refresh,
    aws_iam_role_policy.refresh,
  ]

  tags = {
    Name = "${local.name}-refresh"
  }
}

# No retries. Every step of the handler is idempotent, but a retry of a run that
# died halfway would re-enter the COROS download loop and risk tripping the rate
# limiter for the following day too. Tomorrow's schedule is the retry: the
# handler rebuilds from the archive each time, so a skipped day costs nothing
# but a day of staleness.
resource "aws_lambda_function_event_invoke_config" "refresh" {
  function_name          = aws_lambda_function.refresh.function_name
  maximum_retry_attempts = 0
}
