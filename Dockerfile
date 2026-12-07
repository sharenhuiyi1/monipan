# 云上跑用：docker build -t futures-sim . && docker run -p 7860:7860 -e PORT=7860 futures-sim
FROM node:22-alpine

WORKDIR /app
COPY package.json ./
COPY server.mjs ./
COPY public ./public

ENV PORT=7860
ENV HOST=0.0.0.0
ENV NODE_ENV=production

EXPOSE 7860
CMD ["node", "server.mjs"]
