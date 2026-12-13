FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/data CONFIG_DIR=/app/config
COPY package.json ./
RUN npm install --omit=dev && npm cache clean --force
COPY server.js coop.js ./
COPY public ./public
COPY config ./config
USER node
EXPOSE 3000
HEALTHCHECK CMD wget -qO- http://localhost:3000/healthz || exit 1
CMD ["node", "server.js"]
