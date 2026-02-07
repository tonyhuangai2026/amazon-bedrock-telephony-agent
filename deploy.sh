#!/usr/bin/env bash
set -euo pipefail

# ============================================================
# deploy.sh - Deploy Nova Sonic Twilio to ECS Fargate
#
# Usage:
#   ./deploy.sh                        # Full deploy (stack + build + push + update)
#   ./deploy.sh --stack-only           # Only create/update CloudFormation stack
#   ./deploy.sh --deploy-only          # Only build, push image, and update ECS service
# ============================================================

STACK_NAME="nova-sonic-twilio"
IMAGE_TAG="${IMAGE_TAG:-latest}"
AWS_REGION="${AWS_REGION:-us-east-1}"

# --- Parse arguments ---
STACK_ONLY=false
DEPLOY_ONLY=false
for arg in "$@"; do
  case "$arg" in
    --stack-only)  STACK_ONLY=true ;;
    --deploy-only) DEPLOY_ONLY=true ;;
    *) echo "Unknown argument: $arg"; exit 1 ;;
  esac
done

# --- Helpers ---
log() { echo "==> $*"; }

check_deps() {
  for cmd in aws docker jq; do
    if ! command -v "$cmd" &>/dev/null; then
      echo "Error: '$cmd' is required but not installed."
      exit 1
    fi
  done
}

# --- Step 1: Deploy CloudFormation ---
deploy_stack() {
  log "Deploying CloudFormation stack: ${STACK_NAME}"

  # Prompt for Twilio credentials if not set
  if [ -z "${TWILIO_ACCOUNT_SID:-}" ]; then
    read -rp "TWILIO_ACCOUNT_SID: " TWILIO_ACCOUNT_SID
  fi
  if [ -z "${TWILIO_API_SID:-}" ]; then
    read -rp "TWILIO_API_SID: " TWILIO_API_SID
  fi
  if [ -z "${TWILIO_API_SECRET:-}" ]; then
    read -rsp "TWILIO_API_SECRET: " TWILIO_API_SECRET
    echo
  fi
  if [ -z "${TWILIO_FROM_NUMBER:-}" ]; then
    read -rp "TWILIO_FROM_NUMBER: " TWILIO_FROM_NUMBER
  fi

  aws cloudformation deploy \
    --template-file cloudformation.yaml \
    --stack-name "${STACK_NAME}" \
    --region "${AWS_REGION}" \
    --capabilities CAPABILITY_NAMED_IAM \
    --parameter-overrides \
      TwilioAccountSid="${TWILIO_ACCOUNT_SID}" \
      TwilioApiSid="${TWILIO_API_SID}" \
      TwilioApiSecret="${TWILIO_API_SECRET}" \
      TwilioFromNumber="${TWILIO_FROM_NUMBER}" \
      TwilioVerifiedCallerId="${TWILIO_VERIFIED_CALLER_ID:-}" \
      SipEndpoint="${SIP_ENDPOINT:-}" \
      AwsRegion="${AWS_REGION}" \
      ImageTag="${IMAGE_TAG}" \
      VoiceId="${VOICE_ID:-tiffany}" \
      Temperature="${TEMPERATURE:-0.7}" \
      TopP="${TOP_P:-0.9}" \
      MaxTokens="${MAX_TOKENS:-1024}" \
    --no-fail-on-empty-changeset

  log "CloudFormation stack deployed successfully"
}

# --- Step 2: Build and push Docker image ---
build_and_push() {
  local account_id
  account_id=$(aws sts get-caller-identity --query Account --output text)
  local ecr_uri="${account_id}.dkr.ecr.${AWS_REGION}.amazonaws.com/nova-sonic-twilio"

  log "Logging in to ECR"
  aws ecr get-login-password --region "${AWS_REGION}" | \
    docker login --username AWS --password-stdin "${account_id}.dkr.ecr.${AWS_REGION}.amazonaws.com"

  log "Building Docker image: ${ecr_uri}:${IMAGE_TAG}"
  docker build --platform linux/amd64 -t "${ecr_uri}:${IMAGE_TAG}" .

  log "Pushing image to ECR"
  docker push "${ecr_uri}:${IMAGE_TAG}"

  log "Image pushed: ${ecr_uri}:${IMAGE_TAG}"
}

# --- Step 3: Force new deployment ---
update_ecs_service() {
  log "Forcing new ECS deployment"
  aws ecs update-service \
    --cluster nova-sonic-twilio-cluster \
    --service nova-sonic-twilio-service \
    --force-new-deployment \
    --region "${AWS_REGION}" \
    --query 'service.deployments[0].status' \
    --output text

  log "Waiting for service to stabilize..."
  aws ecs wait services-stable \
    --cluster nova-sonic-twilio-cluster \
    --services nova-sonic-twilio-service \
    --region "${AWS_REGION}"

  log "ECS service updated successfully"
}

# --- Print outputs ---
print_outputs() {
  log "Stack outputs:"
  aws cloudformation describe-stacks \
    --stack-name "${STACK_NAME}" \
    --region "${AWS_REGION}" \
    --query 'Stacks[0].Outputs' \
    --output table
}

# ============================================================
# Main
# ============================================================
check_deps

if [ "$DEPLOY_ONLY" = true ]; then
  build_and_push
  update_ecs_service
  print_outputs
elif [ "$STACK_ONLY" = true ]; then
  deploy_stack
  print_outputs
else
  deploy_stack
  build_and_push
  update_ecs_service
  print_outputs
fi

log "Done! Configure Twilio webhook to the CloudFront URL shown above."
