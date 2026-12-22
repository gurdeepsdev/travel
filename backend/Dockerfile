FROM node:22-alpine

RUN apk add --no-cache ffmpeg font-dejavu

WORKDIR /app

COPY package*.json ./

RUN npm ci --omit=dev

COPY . .

CMD ["npm", "start"]
