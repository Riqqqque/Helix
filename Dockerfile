# syntax=docker/dockerfile:1.7

FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS frontend-build
WORKDIR /build
ENV NODE_OPTIONS=--max-old-space-size=1152 RAYON_NUM_THREADS=2
COPY frontend/package.json frontend/package-lock.json ./frontend/
RUN --mount=type=cache,target=/root/.npm \
    cd frontend && npm ci --no-audit --no-fund
COPY frontend ./frontend
COPY scripts/precompress-assets.mjs ./scripts/precompress-assets.mjs
RUN cd frontend && nice -n 10 npm run build

FROM rust:1.100.1-bookworm@sha256:e8e9a26557403bec5a37ba8b0c3f57ec0992f984ade7dee820071ab418a86b85 AS rust-build
WORKDIR /build
ENV CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=2
COPY Cargo.toml Cargo.lock rustfmt.toml ./
COPY crates ./crates
COPY deploy/benchmark ./deploy/benchmark
COPY docs/openapi.json ./docs/openapi.json
COPY examples ./examples
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/usr/local/cargo/git \
    --mount=type=cache,target=/build/target \
    find crates -type f -exec touch {} + && \
    nice -n 10 cargo build --locked --release -p helixd -p helixctl -p helix-privd -p helix-terminal && \
    install -m 0755 target/release/helixd /tmp/helixd && \
    install -m 0755 target/release/helixctl /tmp/helixctl && \
    install -m 0755 target/release/helix-privd /tmp/helix-privd && \
    install -m 0755 target/release/helix-terminald /tmp/helix-terminald

FROM rust-build AS linux-test
RUN --mount=type=tmpfs,target=/probe-fixtures,size=2415919104 \
    --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/usr/local/cargo/git \
    --mount=type=cache,target=/build/target \
    rustup component add rustfmt clippy && \
    cargo fmt --all -- --check && \
    cargo clippy --locked --workspace --all-targets --all-features -- -D warnings && \
    cargo test --locked --workspace --all-targets --all-features -- --include-ignored && \
    HELIX_DISPOSABLE_API_TEST=1 python3 examples/integrations/server_api_http_smoke.py

FROM scratch AS privd
COPY --from=rust-build /tmp/helix-privd /helix-privd

FROM scratch AS terminald
COPY --from=rust-build /tmp/helix-terminald /helix-terminald

FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e AS dashboard-layout
RUN install -d -m 0755 \
      /layout/app/bin \
      /layout/app/config \
      /layout/app/lib \
      /layout/app/web && \
    install -d -o 10001 -g 10001 -m 0700 \
      /layout/var/lib/helix \
      /layout/var/lib/helix-backups

COPY --from=rust-build /tmp/helixd /layout/app/bin/helixd
COPY --from=rust-build /tmp/helixctl /layout/app/bin/helixctl
COPY --from=rust-build /usr/lib/*/libgcc_s.so.1 /layout/app/lib/libgcc_s.so.1
COPY --from=frontend-build /build/frontend/dist /layout/app/web
RUN find /layout/app/web -type d -exec chmod 0755 {} + && \
    find /layout/app/web -type f -exec chmod 0444 {} +
COPY --chmod=0444 deploy/helix-container.toml /layout/app/config/helix.toml
COPY --chmod=0444 LICENSE /layout/app/LICENSE

FROM gcr.io/distroless/base-nossl-debian12:nonroot@sha256:be40c00dfabd86576d92666e87e406714d5618342de1a0c213ad232de255172e AS dashboard
ARG HELIX_SOURCE_REVISION=unknown
LABEL org.opencontainers.image.title="Helix dashboard" \
      org.opencontainers.image.description="Local-first Linux server control plane" \
      org.opencontainers.image.licenses="AGPL-3.0-or-later" \
      org.opencontainers.image.source="https://github.com/Riqqqque/Helix" \
      org.opencontainers.image.revision="${HELIX_SOURCE_REVISION}"

COPY --from=dashboard-layout --chown=0:0 /layout/app /app
COPY --from=dashboard-layout --chown=10001:10001 --chmod=0700 /layout/var/lib/helix /var/lib/helix
COPY --from=dashboard-layout --chown=10001:10001 --chmod=0700 /layout/var/lib/helix-backups /var/lib/helix-backups

ENV LD_LIBRARY_PATH=/app/lib
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["/app/bin/helixd"]
CMD ["--config", "/app/config/helix.toml"]

FROM nginxinc/nginx-unprivileged:stable-alpine@sha256:f5116ed4606f3eb015dd4a8e28cb9b351476dc0ad4bc6e9f93b19cec130cdf03 AS gateway
ARG HELIX_SOURCE_REVISION=unknown
LABEL org.opencontainers.image.title="Helix LAN gateway" \
      org.opencontainers.image.description="Strict LAN-only reverse-proxy boundary for Helix" \
      org.opencontainers.image.licenses="AGPL-3.0-or-later" \
      org.opencontainers.image.source="https://github.com/Riqqqque/Helix" \
      org.opencontainers.image.revision="${HELIX_SOURCE_REVISION}"
USER root
# At least the patched OpenSSL; newer security releases are accepted so a fresh
# build does not fail once Alpine stops serving an exact older package.
RUN apk add --no-cache --upgrade \
      openssl curl \
      'libcrypto3>=3.5.8-r0' \
      'libssl3>=3.5.8-r0' && \
    sed -i 's/^worker_processes  *auto;/worker_processes 1;/' /etc/nginx/nginx.conf && \
    install -d -o 101 -g 101 -m 0755 /etc/nginx/templates
RUN install -d -o 101 -g 101 -m 0700 /var/lib/helix-tls && touch /var/lib/helix-tls/.volume
COPY deploy/nginx/15-helix-tls.envsh /docker-entrypoint.d/15-helix-tls.envsh
COPY --chown=101:101 deploy/nginx/default.conf.template /etc/nginx/templates/default.conf.template
# Apply modes after BuildKit restores any ACLs inherited by extracted sources.
RUN chmod 0555 /docker-entrypoint.d/15-helix-tls.envsh && \
    chmod 0444 /etc/nginx/templates/default.conf.template
USER 101
EXPOSE 3000
