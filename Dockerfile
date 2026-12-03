# Builds the checker site and serves it as static files.
FROM node:22-alpine AS build
WORKDIR /app
COPY . .
RUN node scripts/build-site.mjs

FROM nginx:1.27-alpine
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/site /usr/share/nginx/html
EXPOSE 8080
