# The application image (046 design D7): one image for the API and every job.
#
# The build stage installs the workspace, builds the web app and runs `pnpm deploy`, which
# writes @tayzu/api with its production dependencies only (workspace packages included) to
# /out. The runtime stage is distroless (no shell, npm or pnpm) and receives nothing but
# /out and the web build. Both bases are pinned by digest (task 1.2); Dependabot bumps them.

FROM node:26.14.0-trixie-slim@sha256:0266f6c9d930c7e62881a56f737231ea23fc02b0e96703da0784a09032f71389 AS build
WORKDIR /repo

# pnpm comes from the root package.json's `packageManager` pin, hash checked by corepack.
COPY package.json ./
RUN corepack enable && corepack install

COPY . .
RUN pnpm install --frozen-lockfile \
 && pnpm --filter @tayzu/web build \
 && pnpm deploy --legacy --filter @tayzu/api --prod /out

FROM gcr.io/distroless/nodejs22-debian13:nonroot@sha256:df9874dc88ade797f8d64afe03815591fc71eb3d8d4a86bf2bda04275b21dab1 AS runtime
WORKDIR /app
COPY --from=build /out /app
COPY --from=build /repo/apps/web/dist /app/web-dist
ENV WEB_DIST_DIR=/app/web-dist
USER nonroot
# The base's entry point is /nodejs/bin/node; `--import tsx` resolves tsx from /app.
CMD ["--import", "tsx", "src/main.ts"]
