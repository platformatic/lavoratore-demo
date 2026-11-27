#!/usr/bin/env bash
# deploy.sh — Build, push and deploy a version of the demo to the EKS cluster of icc-on-eks.
#
#   ./deploy/eks/deploy.sh [version]
#
# It does what deploy-demo.sh of icc-on-eks does for any demo, i.e. one Deployment and one Service per version, which
# ICC registers when the pods report in, plus what this demo needs and that script cannot give:
#
# - the npm token at build time: the Lavoratore packages are private;
# - the id of each pod, the member of the Durable Objects (PLT_INSTANCE_ID);
# - Valkey and the replica of the Durable Objects: the Redis and the Postgres of the stack.
#
# Every run is a new version, with a deployment id as ICC makes them (dpl_ and 28 characters), unless one is given.
#
# Settings, all optional:
#   ICC_ON_EKS_DIR    the checkout of icc-on-eks (default: ../../icc-on-eks from this repository)
#   APP_NAME          the name of the application in ICC (default: lavoratore-demo)
#   MIN_REPLICAS      pods at start, and the least the scaler keeps (default: 2)
#   MAX_REPLICAS      the most the scaler adds (default: 4)
#   MEMORY_REQUEST    default 1Gi
#   MEMORY_LIMIT      default 2Gi
#   CPU_REQUEST       default 250m
#   VALKEY_URL        default: the one ICC uses, read from its Deployment
#   REPLICA_DATABASE  the database of the replica in the Postgres of the stack (default: appdb)
#   NPMRC             the npm configuration with the token (default: ~/.npmrc)
#   MAX_OBJECTS       when set, caps the Durable Objects each worker keeps in memory, to see the saturation scale
#                     the application: not for a normal deploy
#   MODELS_ENV_FILE   an env file with the real models of the agents, as in "A real model for the agents" of DEMO.md:
#                     PLT_AGENT_PROVIDER, PLT_AGENT_MODEL, PLT_CODER_PROVIDER, PLT_CODER_MODEL and the API keys. It
#                     becomes the Kubernetes secret <app>-models, which the version reads its environment from. Without
#                     it the version uses the scripted models of the image, even when the secret exists.
#
# Requirements: jq, docker, envsubst, node, the aws CLI and kubectl, with the "platformatic" profile, and
# ./deploy.sh of icc-on-eks run at least once, for infra/cdk-outputs.json.
#
# Every kubectl call names the context of the cluster: the current context of the machine is neither used nor
# changed. On failure the Kubernetes resources of the version are removed.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ICC_ON_EKS_DIR="${ICC_ON_EKS_DIR:-${ROOT_DIR}/../../icc-on-eks}"
APP_NAME="${APP_NAME:-lavoratore-demo}"
MIN_REPLICAS="${MIN_REPLICAS:-2}"
MAX_REPLICAS="${MAX_REPLICAS:-4}"
MEMORY_REQUEST="${MEMORY_REQUEST:-1Gi}"
MEMORY_LIMIT="${MEMORY_LIMIT:-2Gi}"
CPU_REQUEST="${CPU_REQUEST:-250m}"
REPLICA_DATABASE="${REPLICA_DATABASE:-appdb}"
NPMRC="${NPMRC:-${HOME}/.npmrc}"
MAX_OBJECTS="${MAX_OBJECTS:-}"
MODELS_ENV_FILE="${MODELS_ENV_FILE:-}"

STACK="IccEksStack"
NAMESPACE="platformatic"
OUTPUTS="${ICC_ON_EKS_DIR}/infra/cdk-outputs.json"

die () { echo "Error: $*" >&2; exit 1; }

if [[ $# -gt 1 ]]; then
  die "usage: $0 [version]"
fi

for tool in jq docker envsubst node aws kubectl; do
  command -v "${tool}" >/dev/null 2>&1 || die "missing required tool: ${tool}"
done

[[ -f "${OUTPUTS}" ]] || die "${OUTPUTS} not found: run ./deploy.sh of icc-on-eks first, or set ICC_ON_EKS_DIR"
[[ -f "${NPMRC}" ]] || die "${NPMRC} not found: the Lavoratore packages are private, and the build needs an npm token"
[[ -z "${MODELS_ENV_FILE}" || -f "${MODELS_ENV_FILE}" ]] || die "${MODELS_ENV_FILE} not found"

# The deployment id must end in a letter or a digit: it is a label value too
generate_deployment_id () {
  node -e "const { randomBytes } = require('node:crypto'); let id; do { id = 'dpl_' + randomBytes(21).toString('base64url') } while (!/[A-Za-z0-9]$/.test(id)); console.log(id)"
}

VERSION="${1:-$(generate_deployment_id)}"

if [[ -z "${AWS_ACCESS_KEY_ID:-}" ]]; then
  export AWS_PROFILE="${AWS_PROFILE:-platformatic}"
fi

CLUSTER="$(jq -r ".${STACK}.ClusterName" "${OUTPUTS}")"
REGION="$(jq -r ".${STACK}.Region" "${OUTPUTS}")"
DOMAIN="$(jq -r ".${STACK}.Domain" "${OUTPUTS}")"
ACCOUNT_ID="$(aws sts get-caller-identity --query Account --output text)"
KCTX="arn:aws:eks:${REGION}:${ACCOUNT_ID}:cluster/${CLUSTER}"

kctl () { kubectl --context "${KCTX}" -n "${NAMESPACE}" "$@"; }

# The context is added to the kubeconfig when it is missing, without making it the current one
if ! kubectl config get-contexts -o name | grep -qx "${KCTX}"; then
  current="$(kubectl config current-context 2>/dev/null || true)"
  aws eks update-kubeconfig --name "${CLUSTER}" --region "${REGION}" >/dev/null
  if [[ -n "${current}" ]]; then
    kubectl config use-context "${current}" >/dev/null
  fi
fi

kctl get deployment icc >/dev/null 2>&1 || die "the cluster ${CLUSTER} is not reachable, or ICC is not deployed in it"

if [[ -z "${VALKEY_URL:-}" ]]; then
  VALKEY_URL="$(kctl get deployment icc -o jsonpath="{.spec.template.spec.containers[0].env[?(@.name=='PLT_ICC_VALKEY_CONNECTION_STRING')].value}")"
fi

[[ -n "${VALKEY_URL}" ]] || die "cannot read the Valkey URL from the Deployment of ICC: set VALKEY_URL"
kctl get secret db-credentials >/dev/null 2>&1 || die "the secret db-credentials is not in the namespace ${NAMESPACE}"

HOST="${APP_NAME}.apps.${DOMAIN}"
ECR_REGISTRY="${ACCOUNT_ID}.dkr.ecr.${REGION}.amazonaws.com"
ECR_REPO_NAME="icc-demos/${APP_NAME}"
NEW_TAG="$(date +%Y%m%d%H%M%S)"
IMAGE="${ECR_REGISTRY}/${ECR_REPO_NAME}:${NEW_TAG}"
# The workload is named after the image tag: a deployment id is not a valid name
WORKLOAD="${APP_NAME}-${NEW_TAG}"

echo "==> Deploying ${APP_NAME}"
echo "    Cluster: ${CLUSTER}"
echo "    Host:    https://${HOST}"
echo "    Version: ${VERSION}"
echo "    Pods:    ${MIN_REPLICAS} to ${MAX_REPLICAS}"

RENDERED=""
BUILD_DIR=""
MODELS_FILE=""
cleanup () {
  local code=$?
  if [[ -n "${RENDERED}" && -f "${RENDERED}" ]]; then
    if [[ ${code} -ne 0 ]]; then
      echo "" >&2
      echo "==> The deploy failed: removing the Kubernetes resources of the version" >&2
      kctl delete -f "${RENDERED}" --ignore-not-found >&2 || true
    fi
    rm -f "${RENDERED}"
  fi
  if [[ -n "${BUILD_DIR}" && -d "${BUILD_DIR}" ]]; then
    rm -rf "${BUILD_DIR}"
  fi
  if [[ -n "${MODELS_FILE}" && -f "${MODELS_FILE}" ]]; then
    rm -f "${MODELS_FILE}"
  fi
}
trap cleanup EXIT

echo "==> Ensuring the ECR repository ${ECR_REPO_NAME} exists"
aws ecr describe-repositories --repository-names "${ECR_REPO_NAME}" --region "${REGION}" >/dev/null 2>&1 \
  || aws ecr create-repository --repository-name "${ECR_REPO_NAME}" --region "${REGION}" >/dev/null

# The cap on the objects in memory is part of the configuration of the application: the image of such a version is
# built from a copy of the repository, which is left as it is
CONTEXT_DIR="${ROOT_DIR}"
if [[ -n "${MAX_OBJECTS}" ]]; then
  [[ "${MAX_OBJECTS}" =~ ^[0-9]+$ ]] || die "MAX_OBJECTS must be a number"
  BUILD_DIR="$(mktemp -d -t "${APP_NAME}-build.XXXXXX")"
  tar -C "${ROOT_DIR}" --exclude=node_modules --exclude=.git -cf - . | tar -C "${BUILD_DIR}" -xf -
  node -e "
    const fs = require('node:fs')
    const file = process.argv[1] + '/services/lavoratore-demo/watt.json'
    const config = JSON.parse(fs.readFileSync(file, 'utf8'))
    config.lavoratore.durableObjects.memory = { ...config.lavoratore.durableObjects.memory, maxObjects: Number(process.argv[2]) }
    fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n')
  " "${BUILD_DIR}" "${MAX_OBJECTS}"
  CONTEXT_DIR="${BUILD_DIR}"
  echo "==> This version keeps at most ${MAX_OBJECTS} Durable Objects in memory for each worker"
fi

echo "==> Building the image (tag ${NEW_TAG})"
docker build --platform linux/amd64 \
  --secret "id=npmrc,src=${NPMRC}" \
  --build-arg PLT_DEPLOYMENT_ID="${VERSION}" \
  -t "${IMAGE}" "${CONTEXT_DIR}"

BAKED="$(docker image inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "${IMAGE}" | sed -n 's/^PLT_DEPLOYMENT_ID=//p' | tail -1)"
[[ "${BAKED}" == "${VERSION}" ]] || die "the image exposes PLT_DEPLOYMENT_ID=${BAKED:-<unset>}, not ${VERSION}"

echo "==> Pushing ${IMAGE}"
aws ecr get-login-password --region "${REGION}" | docker login --username AWS --password-stdin "${ECR_REGISTRY}" >/dev/null
docker push "${IMAGE}"

# The real models: the env file becomes a secret of the cluster, which the version reads its environment from. Its
# values are never printed. The lines are cleaned first: kubectl takes a line as it is, spaces and quotes included.
ENV_FROM=""
MODELS_SECRET="${APP_NAME}-models"
if [[ -n "${MODELS_ENV_FILE}" ]]; then
  MODELS_FILE="$(mktemp -t "${APP_NAME}-models.XXXXXX")"
  chmod 600 "${MODELS_FILE}"
  sed -E -e 's/^[[:space:]]*(export[[:space:]]+)?//' -e 's/[[:space:]]+$//' -e '/^(#|$)/d' \
    -e "s/^([A-Za-z_][A-Za-z0-9_]*)=([\"'])(.*)\\2$/\\1=\\3/" "${MODELS_ENV_FILE}" > "${MODELS_FILE}"
  grep -qvE '^[A-Za-z_][A-Za-z0-9_]*=' "${MODELS_FILE}" && die "${MODELS_ENV_FILE} has lines which are not NAME=value"
  echo "==> The agents use the models of ${MODELS_ENV_FILE}: $(cut -d= -f1 "${MODELS_FILE}" | tr '\n' ' ')"
  kctl create secret generic "${MODELS_SECRET}" --from-env-file="${MODELS_FILE}" --dry-run=client -o yaml | kctl apply -f - >/dev/null
  ENV_FROM="
          envFrom:
            - secretRef:
                name: ${MODELS_SECRET}"
fi

RENDERED="$(mktemp -t "${APP_NAME}-eks.XXXXXX")"
# Only these variables are replaced: the manifest also has $(DB_USER) and the like, which Kubernetes replaces
APP_NAME="${APP_NAME}" NAMESPACE="${NAMESPACE}" IMAGE="${IMAGE}" HOST="${HOST}" VERSION="${VERSION}" WORKLOAD="${WORKLOAD}" \
  MIN_REPLICAS="${MIN_REPLICAS}" MAX_REPLICAS="${MAX_REPLICAS}" CPU_REQUEST="${CPU_REQUEST}" \
  MEMORY_REQUEST="${MEMORY_REQUEST}" MEMORY_LIMIT="${MEMORY_LIMIT}" VALKEY_URL="${VALKEY_URL}" \
  REPLICA_DATABASE="${REPLICA_DATABASE}" ENV_FROM="${ENV_FROM}" \
  envsubst '${APP_NAME} ${NAMESPACE} ${IMAGE} ${HOST} ${VERSION} ${WORKLOAD} ${MIN_REPLICAS} ${MAX_REPLICAS} ${CPU_REQUEST} ${MEMORY_REQUEST} ${MEMORY_LIMIT} ${VALKEY_URL} ${REPLICA_DATABASE} ${ENV_FROM}' \
  < "${ROOT_DIR}/deploy/eks/app.yaml.tmpl" > "${RENDERED}"

echo "==> Applying the Deployment and the Service of ${WORKLOAD}"
kctl apply -f "${RENDERED}"

echo "==> Waiting for ${WORKLOAD} to roll out"
kctl rollout status "deployment/${WORKLOAD}" --timeout=300s

echo "==> Done. ${APP_NAME} ${VERSION} is at https://${HOST}"
echo "    ICC registers the version and creates its route once the pods report in, then promotes them:"
echo "    until then they serve no Durable Object class."
echo "    Versions: kubectl --context ${KCTX} -n ${NAMESPACE} get deploy -l app.kubernetes.io/name=${APP_NAME}"
echo "    Remove:   ${ICC_ON_EKS_DIR}/undeploy-demo.sh ${APP_NAME}"
