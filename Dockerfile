FROM node:20-slim

# Prisma requires openssl & ca-certificates
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
COPY prisma ./prisma/
RUN npm ci --omit=dev && npx prisma generate

COPY . .

ENV NODE_ENV=production
EXPOSE 5000

CMD ["npm", "start"]
