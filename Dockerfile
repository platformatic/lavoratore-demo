# Lavoratore needs Node.js >= 24.15 (node:sqlite run-time limits)
FROM node:24-slim

ENV APP_HOME=/home/app/node/

RUN mkdir -p $APP_HOME/node_modules && chown -R node:node $APP_HOME
# TEMPORARY: the alpha of platformatic/watt-extra#315 (application commands and the deployment context). Back to
# "@platformatic/watt-extra@latest" once it is released.
RUN npm install -g "@platformatic/watt-extra@1.22.0-alpha.4"

WORKDIR $APP_HOME

COPY ./ ./

RUN --mount=type=secret,id=npmrc,target=/root/.npmrc npm install --omit=dev

EXPOSE 3042
EXPOSE 3043
EXPOSE 9090

ENV PORT=3042
ENV PLT_DO_PORT=3043
ENV PLT_METRICS_PORT=9090
ENV PLT_LOG_LEVEL=info
ENV PLT_WORKERS=2
ENV PLT_ICC_URL="http://icc.platformatic.svc.cluster.local"
ENV PLT_DO_VALKEY_URL="redis://:default@valkey.default.svc.cluster.local:6379"
ENV PLT_DO_REPLICA_URL="postgres://postgres:postgres@postgres.default.svc.cluster.local:5432/postgres"
ENV PLT_DO_SECRET="lavoratore-demo-secret"
ENV PLT_DO_STORAGE_PATH="/tmp/durable-objects"
ENV PLT_AGENT_PROVIDER=faux
ENV PLT_CODER_PROVIDER=scripted
# Every deployed demo asks for these credentials, see the fetch handler of the Worker. Running it locally from the
# repository asks for none.
ENV PLT_DEMO_USERNAME=platformatic
ENV PLT_DEMO_PASSWORD=durable-objects

# The id of the deployment, baked in by whoever builds a version for ICC: ICC routes a version by it, and Lavoratore
# orders the deployments of the Durable Objects by it. Empty when the image is built without it.
ARG PLT_DEPLOYMENT_ID=
ENV PLT_DEPLOYMENT_ID=$PLT_DEPLOYMENT_ID

CMD [ "watt-extra", "start" ]
