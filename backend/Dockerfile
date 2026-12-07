FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ENV PORT=8787
EXPOSE 8787
CMD ["npx", "tsx", "src/index.ts"]
