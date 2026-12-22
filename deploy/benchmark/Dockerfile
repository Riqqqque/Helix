FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8
WORKDIR /opt/benchmark
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
    && npm cache clean --force && test -x /usr/bin/timeout
COPY client.mjs ./
# The broker stages these files as 0600 and COPY keeps that mode, so the
# unprivileged player could not read them. COPY --chmod needs BuildKit.
RUN chmod 0644 client.mjs package.json package-lock.json
USER node
# Fail the build, not the test, if the player cannot read its own client.
RUN test -r client.mjs && test -r package.json
ENTRYPOINT ["/usr/bin/timeout", "--kill-after=5s", "410s", "node", "--max-old-space-size=512", "client.mjs"]
