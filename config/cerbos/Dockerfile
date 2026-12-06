# The Cerbos sidecar image (046 design D7, J2, N14, Q50): the engine pinned in
# .github/workflows/ci.yml, the reviewed production configuration and the
# policy bundle of the same commit, so the API revision and every job sidecar
# evaluate the policies they were built with, with no volume. Built from the
# repository root (`docker build -f config/cerbos/Dockerfile .`); the root
# .dockerignore keeps policies/ and config/ in the context.

# ghcr.io/cerbos/cerbos:0.55.0, the digest of ci.yml and compose.yaml.
FROM ghcr.io/cerbos/cerbos:0.55.0@sha256:4b9d3b58c4f11c1b8953bc798d8d086e64f276882253ab169625fddc7f432515

# /policies is storage.disk.directory of config/cerbos.production.yaml. The
# files stay owned by root and world-readable, so the engine reads them and
# cannot change them.
COPY policies/ /policies/
COPY config/cerbos.production.yaml /config/cerbos.production.yaml

# The base image declares no user and runs as root (N14).
USER 65532:65532

ENTRYPOINT ["/cerbos"]
CMD ["server", "--config=/config/cerbos.production.yaml"]
