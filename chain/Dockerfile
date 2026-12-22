FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY contracts/ contracts/
COPY compile.mjs ./
RUN node compile.mjs && mkdir /state && chown node:node /state
FROM node:22-bookworm-slim
WORKDIR /app
COPY --from=build /app/node_modules node_modules/
COPY --from=build /app/artifacts artifacts/
COPY --from=build --chown=node:node /state /state
COPY ops.mjs status.mjs ./
ENV STATE_DIR=/state HOME=/tmp
USER node
CMD ["node","ops.mjs","watch"]
