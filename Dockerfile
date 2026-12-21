FROM node:22-alpine
# Optional cross-platform photo OCR (Tesseract). If the package is unavailable the build still succeeds and the UI hides photo OCR.
RUN apk add --no-cache tesseract-ocr tesseract-ocr-data-eng || apk add --no-cache tesseract-ocr || true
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
