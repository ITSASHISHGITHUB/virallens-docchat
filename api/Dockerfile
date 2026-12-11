FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
# tsx (a dev dependency) runs the TypeScript directly; no separate build step.
RUN npm ci --include=dev && npm cache clean --force
COPY tsconfig.json ./
COPY src ./src
RUN mkdir -p /data/uploads && chown -R node:node /data /app
USER node
EXPOSE 4000
CMD ["npx", "tsx", "src/index.ts"]
