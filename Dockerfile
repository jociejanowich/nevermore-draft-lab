# Nevermore Draft Lab — Node 24 + the Turso client.
FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server ./server
COPY public ./public
ENV NODE_ENV=production PORT=8080 DB_PATH=/data/nevermore.db
# Set TURSO_DATABASE_URL / TURSO_AUTH_TOKEN to store accounts in Turso, or mount a volume at /data.
VOLUME ["/data"]
EXPOSE 8080
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.js"]
