# Backend «Не забыл» — Express API на Node.js
FROM node:22-alpine

WORKDIR /app

# Сначала зависимости — для кеширования слоёв.
COPY package.json ./
RUN npm install --omit=dev

# Затем исходники и миграции.
COPY . .

# Backend слушает 0.0.0.0:8000 (порт берётся из ENV PORT).
EXPOSE 8000

CMD ["npm", "run", "start"]
