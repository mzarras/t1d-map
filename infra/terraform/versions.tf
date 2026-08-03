terraform {
  required_version = ">= 1.5"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }

    # Zips the esbuild bundle in ../lambda/dist for the refresh function.
    archive = {
      source  = "hashicorp/archive"
      version = "~> 2.4"
    }
  }

  # State is intentionally local for now (same convention as zen-predict-infra
  # and nightscout-infra). To move it to S3 later, create a (separate,
  # pre-existing) state bucket + DynamoDB lock table and uncomment:
  #
  # backend "s3" {
  #   bucket         = "my-terraform-state-bucket"
  #   key            = "t1dmap/terraform.tfstate"
  #   region         = "us-east-1"
  #   dynamodb_table = "terraform-locks"
  #   encrypt        = true
  # }
}

# us-east-1 is not a preference: CloudFront's viewer certificate MUST be issued
# there, and this stack has no other regional resources — so a single provider
# covers everything and no aliased provider is needed.
provider "aws" {
  region = var.aws_region

  default_tags {
    tags = merge(
      {
        Project   = "t1dmap"
        ManagedBy = "terraform"
      },
      var.tags,
    )
  }
}
