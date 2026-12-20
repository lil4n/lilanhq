FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=8899
ENV DATA_DIR=/data
COPY package.json ./
COPY server ./server
COPY public ./public
EXPOSE 8899
VOLUME ["/data"]
CMD ["node", "server/server.js"]
