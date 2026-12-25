FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
# Only installs the optional Anthropic SDK; the server itself has no dependencies.
RUN npm ci --omit=dev --no-audit --no-fund
COPY server.js ./
COPY lib ./lib
COPY public ./public
COPY --chown=node:node data ./data
USER node
EXPOSE 3000
CMD ["node", "server.js"]
