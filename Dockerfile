# syntax=docker/dockerfile:1
FROM node:24-bookworm-slim AS build
WORKDIR /srv/moimin
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY assets ./assets
COPY shared ./shared
COPY supabase/functions ./supabase/functions
COPY web ./web
COPY android-native/export.mjs ./android-native/export.mjs
COPY scripts/rebuild-rag-index.mjs ./scripts/rebuild-rag-index.mjs
ARG VITE_PLANNING_AI_ENDPOINT=
ARG VITE_CHAT_AI_ENDPOINT=
ENV SPOTLOG_GROUP_BASE=/ VITE_MOIMIN_BACKEND=local VITE_ACCOUNT_REVIEW_MODE=0
RUN npm run build && node android-native/export.mjs /srv/moimin/sample-catalog \
  && mkdir -p web/group-site/dist/media \
  && cp -R /srv/moimin/sample-catalog/media/catalog web/group-site/dist/media/catalog

FROM node:24-bookworm-slim
WORKDIR /srv/moimin
ENV NODE_ENV=production MOIMIN_BIND_HOST=0.0.0.0 MOIMIN_PORT=8080 MOIMIN_DATA_DIR=/var/lib/moimin \
    MOIMIN_MEDIA_DIR=/var/lib/moimin-photos MOIMIN_PUBLIC_CATALOG_FILE=/srv/moimin/sample-catalog/seed.json
COPY --from=build /srv/moimin/package.json ./
COPY --from=build /srv/moimin/web/group-site/dist ./web/group-site/dist
COPY --from=build /srv/moimin/web/server ./web/server
COPY --from=build /srv/moimin/web/src ./web/src
COPY --from=build /srv/moimin/scripts/rebuild-rag-index.mjs ./scripts/rebuild-rag-index.mjs
COPY --from=build /srv/moimin/shared ./shared
COPY --from=build /srv/moimin/assets/semantic-search ./assets/semantic-search
COPY --from=build /srv/moimin/node_modules/@huggingface/tokenizers ./node_modules/@huggingface/tokenizers
COPY --from=build /srv/moimin/supabase/functions ./supabase/functions
COPY --from=build /srv/moimin/sample-catalog ./sample-catalog
RUN install -d -m 0700 -o node -g node /var/lib/moimin /var/lib/moimin-photos
VOLUME ["/var/lib/moimin", "/var/lib/moimin-photos"]
USER node
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=4s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.MOIMIN_PORT + '/healthz').then(r => { if (!r.ok) process.exitCode = 1; }).catch(() => { process.exitCode = 1; })"]
CMD ["node", "web/server/local/serve.mjs"]
