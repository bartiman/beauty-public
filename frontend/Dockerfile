# Frontend «Не забыл» — Vue 3 + Vite (dev/preview-режим)
FROM node:22-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

# Сборка статики и запуск preview-сервера на 0.0.0.0:8001.
RUN npm run build

EXPOSE 8001

CMD ["npm", "run", "preview"]
