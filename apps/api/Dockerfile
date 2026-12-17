# Octopus API image. Build from the repository root:
#   docker build -f apps/api/Dockerfile -t octopus-api .
# The API reads shared files from fixtures/ (icon keys, currencies, the DGE demo), so the image
# keeps the repository layout: /repo/apps/api and /repo/fixtures.
FROM python:3.13-slim AS build
COPY --from=ghcr.io/astral-sh/uv:0.9 /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PROJECT_ENVIRONMENT=/opt/venv UV_PYTHON_DOWNLOADS=never
WORKDIR /repo/apps/api
COPY apps/api/pyproject.toml apps/api/uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY apps/api/ ./
RUN uv sync --frozen --no-dev

FROM python:3.13-slim
RUN useradd --system --uid 10001 --no-create-home octopus
COPY --from=build /opt/venv /opt/venv
COPY --from=build /repo/apps/api /repo/apps/api
COPY fixtures /repo/fixtures
ENV PATH=/opt/venv/bin:$PATH PYTHONUNBUFFERED=1 OCTOPUS_ENVIRONMENT=prod
WORKDIR /repo/apps/api
USER 10001
EXPOSE 8000
# The same image runs migrations: `alembic upgrade head` (Container Apps job).
CMD ["uvicorn", "octopus.main:create_app", "--factory", "--host", "0.0.0.0", "--port", "8000", "--no-access-log"]
