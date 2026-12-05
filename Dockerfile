FROM node:24-alpine
WORKDIR /app
COPY express/package.json express/package-lock.json ./
RUN npm ci --omit=dev
COPY express/src ./express/src
COPY docs/openapi.json ./docs/openapi.json
ENV NODE_ENV=production
ENV PORT=8080
ENV REKAP_DEMO_MODE=false
EXPOSE 8080
USER node
CMD ["node", "express/src/server.js"]
