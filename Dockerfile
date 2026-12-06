# Builds the checker site and serves it as static files.
# Staging: the submitted version (tag deploy-r4, unpacked to _old/ by scripts/stage.sh) stays at /, the new one is at /preview/.
FROM node:22-alpine AS build
WORKDIR /app
COPY . .
RUN node scripts/build-site.mjs && if [ -d _old ]; then (cd _old && node scripts/build-site.mjs); fi

FROM nginx:1.27-alpine
COPY deploy/default.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/site /usr/share/nginx/html/preview
COPY --from=build /app/_old/site /usr/share/nginx/html
# Blind side-by-side judging: the same two versions under neutral paths.
COPY --from=build /app/site /usr/share/nginx/html/x/ka/
COPY --from=build /app/_old/site /usr/share/nginx/html/x/rb/
EXPOSE 8080
