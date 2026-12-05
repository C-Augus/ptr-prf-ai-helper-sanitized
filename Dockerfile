# Etapa 1: gera o front estático (next build com output "export" -> ./out)
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# URL de redirecionamento ao fim do roteiro (opcional), embutida no front no build
ARG NEXT_PUBLIC_REDIRECT_URL=""
ENV NEXT_PUBLIC_REDIRECT_URL=$NEXT_PUBLIC_REDIRECT_URL
RUN npm run build

# Etapa 2: servidor Node que entrega o front e faz a ponte /realtime com o Azure OpenAI
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/out ./out
COPY server ./server
USER node
EXPOSE 3000
CMD ["node", "server/server.mjs"]
