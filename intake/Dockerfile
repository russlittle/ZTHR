# Built from the repository root: docker build -f intake/Dockerfile .
# Node runs the TypeScript directly; there is no build step and no dependency to install.
FROM node:22-slim
ENV NODE_ENV=production INTAKE_STORE=gcs PORT=8080
WORKDIR /app
COPY intent/blocks/ intent/blocks/
COPY intent/factory/walks/ /tmp/walks/
COPY files/src/gcs.ts files/src/gcs.ts
COPY intake/package.json intake/LICENSE intake/
COPY intake/src/ intake/src/
# Only the intake definitions travel with the image, never a workspace.
RUN mkdir -p intent/factory/walks && cd /tmp/walks && for d in */; do if [ -f "$d/intake/form.json" ]; then mkdir -p "/app/intent/factory/walks/$d/intake" && cp "$d/intake/form.json" "/app/intent/factory/walks/$d/intake/"; fi; done && cd /app && rm -rf /tmp/walks \
  && find intent/blocks -name '*.test.ts' -delete && chown -R node:node /app
USER node
EXPOSE 8080
CMD ["node", "intake/src/main.ts"]
