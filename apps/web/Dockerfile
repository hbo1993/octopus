# Octopus web image. Build from the repository root:
#   docker build -f apps/web/Dockerfile -t octopus-web .
# The build reads fixtures/validation (shared icon keys), so the context is the repo root.
FROM node:22-alpine AS build
RUN corepack enable && corepack prepare pnpm@10.34.9 --activate
WORKDIR /repo/apps/web
COPY apps/web/package.json apps/web/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY fixtures /repo/fixtures
COPY apps/web/ ./
RUN pnpm build

FROM nginxinc/nginx-unprivileged:1.27-alpine
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html
COPY apps/web/deploy/default.conf.template /etc/nginx/templates/default.conf.template
COPY apps/web/deploy/octopus-proxy.inc /etc/nginx/templates/octopus-proxy.inc.template
# At start-up nginx fills ${OCTOPUS_API_URL} into both templates (written to conf.d); only
# default.conf is loaded as a server, octopus-proxy.inc is included by its /api and /auth blocks.
ENV OCTOPUS_API_URL=http://octopus-api
EXPOSE 8080
