FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json ./shared/package.json
COPY services/user/package.json ./services/user/package.json
COPY services/catalog/package.json ./services/catalog/package.json
COPY services/notification/package.json ./services/notification/package.json
COPY services/provider/package.json ./services/provider/package.json
COPY services/availability/package.json ./services/availability/package.json
COPY services/booking/package.json ./services/booking/package.json
COPY services/logging/package.json ./services/logging/package.json
RUN npm ci --omit=dev --workspace=@bookify/notification --ignore-scripts && npm cache clean --force
COPY shared/src ./shared/src
COPY services/notification/src ./services/notification/src
ENV NODE_ENV=production
USER node
CMD ["node", "services/notification/src/server.js"]
