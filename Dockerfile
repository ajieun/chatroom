FROM node:20-alpine
WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev && npm cache clean --force
COPY --chown=node:node . .
RUN apk add --no-cache su-exec \
    && mkdir -p /app/uploads \
    && chown node:node /app/uploads \
    && chmod +x /app/docker-entrypoint.sh
ENV NODE_ENV=production PORT=3000 MAX_USERS=200 MAX_MESSAGES_PER_MINUTE=24 HISTORY_LIMIT=80 MAX_IMAGE_MB=5 MAX_FILE_KB=512
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 CMD node -e "fetch('http://127.0.0.1:3000/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/app/docker-entrypoint.sh"]
CMD ["node", "server.js"]
