# ObeyMe: one small image, no outside packages (Node.js 24 built-ins only:
# post-quantum receipt signatures with ML-DSA, Argon2id passwords).
FROM node:24-slim
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY ui ./ui
COPY vendor ./vendor
COPY scripts ./scripts
ENV NODE_ENV=production OBEYME_DATA_DIR=/data OBEYME_HOST=0.0.0.0 PORT=4700
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 4700
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:4700/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--experimental-strip-types", "--no-warnings", "src/server.ts"]
