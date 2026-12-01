FROM node:22-bookworm-slim AS frontend-build
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
ARG VITE_FORMS4WEB_PUBLIC_ORIGIN
ARG VITE_FORMS4WEB_APP_ORIGIN
ARG VITE_FORMS4WEB_API_ORIGIN
ARG VITE_FORMS4WEB_X_HANDLE
ARG VITE_FORMS4WEB_USERJOT_PROJECT_ID
ARG VITE_FORMS4WEB_USERJOT_URL
ARG VITE_FORMS4WEB_STATUS_URL
ARG VITE_FORMS4WEB_BETTER_STACK_URL
ARG VITE_FORMS4WEB_DOCS_URL
ENV VITE_FORMS4WEB_PUBLIC_ORIGIN=$VITE_FORMS4WEB_PUBLIC_ORIGIN \
    VITE_FORMS4WEB_APP_ORIGIN=$VITE_FORMS4WEB_APP_ORIGIN \
    VITE_FORMS4WEB_API_ORIGIN=$VITE_FORMS4WEB_API_ORIGIN \
    VITE_FORMS4WEB_X_HANDLE=$VITE_FORMS4WEB_X_HANDLE \
    VITE_FORMS4WEB_USERJOT_PROJECT_ID=$VITE_FORMS4WEB_USERJOT_PROJECT_ID \
    VITE_FORMS4WEB_USERJOT_URL=$VITE_FORMS4WEB_USERJOT_URL \
    VITE_FORMS4WEB_STATUS_URL=$VITE_FORMS4WEB_STATUS_URL \
    VITE_FORMS4WEB_BETTER_STACK_URL=$VITE_FORMS4WEB_BETTER_STACK_URL \
    VITE_FORMS4WEB_DOCS_URL=$VITE_FORMS4WEB_DOCS_URL
RUN npm run build

FROM node:22-bookworm-slim AS docs-build
WORKDIR /app/docs
COPY docs/package*.json ./
RUN npm ci
COPY docs/ ./
ARG VITE_FORMS4WEB_PUBLIC_ORIGIN
ARG VITE_FORMS4WEB_APP_ORIGIN
ARG VITE_FORMS4WEB_DOCS_URL
RUN npm run build

FROM node:22-bookworm-slim AS backend-dependencies
WORKDIR /app/backend
COPY backend/package*.json ./
RUN npm ci --omit=dev && mkdir -p /app/backend/data

FROM gcr.io/distroless/nodejs22-debian13:nonroot@sha256:c73ddeb03e1dc2d579aa111c83d6699c6b8b487e35c0c631d4a3a20229fc25ee AS runtime
WORKDIR /app/backend
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    PATH=/nodejs/bin:/usr/bin \
    DOCS_DIST=/app/docs/build \
    HOME=/app/backend/data
COPY backend/package.json ./package.json
COPY --from=backend-dependencies /app/backend/node_modules ./node_modules
COPY --from=backend-dependencies --chown=1000:1000 /app/backend/data ./data
COPY backend/src ./src
COPY --from=frontend-build /app/frontend/dist /app/frontend/dist
COPY --from=docs-build /app/docs/build /app/docs/build
USER 1000:1000
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=8s --start-period=20s CMD ["node", "src/ops-status.js", "--container"]
ENTRYPOINT []
CMD ["node", "src/server.js"]
