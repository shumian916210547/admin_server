FROM node:24.24.0-alpine AS runtime

WORKDIR /app
RUN apk add --no-cache ffmpeg && ffmpeg -hide_banner -encoders 2>/dev/null | grep -q ' libx264 '
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm ls --omit=dev --depth=0 && node -e "require('parse-server'); require('express'); require('pg')"
COPY --chown=root:node --chmod=u=rwX,g=rX,o= . .
RUN mkdir -p resources/.tmp resources/cameras resources/collab logs \
    && chown -R node:node resources logs && chmod 0700 resources resources/.tmp resources/cameras resources/collab logs

ENV NODE_ENV=production
USER node
EXPOSE 3000
CMD ["node", "app.js"]
