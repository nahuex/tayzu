# The telemetry collector image (046 design D6, D8; Q26, Q44): the contrib
# collector pinned in scripts/ci/Dockerfile.images (stage otel-collector, the
# image the group 3 tests run) with the reviewed production configuration, so
# the collector app runs exactly config/otel-collector/config.yaml. Built from
# the repository root (`docker build -f config/otel-collector/Dockerfile .`),
# as config/cerbos/Dockerfile is.

# otel/opentelemetry-collector-contrib:0.165.0, the digest of
# scripts/ci/Dockerfile.images.
FROM otel/opentelemetry-collector-contrib:0.165.0@sha256:e40d61f10c9a617cca1ffd1be4d7e2b3a4b0f0001798ff07e58cabe82e618cea

# The file the base image's command loads (`--config
# /etc/otelcol-contrib/config.yaml`), so no CMD or ENTRYPOINT is set here. It
# stays owned by root and world-readable: the collector reads it and cannot
# change it. The base image already runs as a non-root user.
COPY config/otel-collector/config.yaml /etc/otelcol-contrib/config.yaml
