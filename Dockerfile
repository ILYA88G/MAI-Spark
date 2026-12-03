FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY .openai/hosting.json .openai/hosting.json
COPY drizzle ./drizzle
COPY public ./public
COPY src ./src
COPY scripts/build.mjs scripts/build.mjs
RUN npm run build

FROM node:24-bookworm-slim
WORKDIR /app
ENV HOST=0.0.0.0 PORT=3000 MAI_DATA_DIR=/var/lib/mai-spark
RUN install -d -o node -g node -m 0700 /var/lib/mai-spark
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --chown=node:node scripts/self-host*.mjs ./scripts/
USER node
EXPOSE 3000
VOLUME ["/var/lib/mai-spark"]
CMD ["node", "scripts/self-host.mjs"]