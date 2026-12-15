# Nevermore Draft Lab — no dependencies to install; just Node 24.
FROM node:24-slim
WORKDIR /app
COPY package.json ./
COPY server ./server
COPY public ./public
ENV NODE_ENV=production PORT=8080 DB_PATH=/data/nevermore.db
# Mount a persistent volume at /data so accounts, targets and rankings survive restarts.
VOLUME ["/data"]
EXPOSE 8080
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.js"]
