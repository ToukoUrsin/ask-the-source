# Builds the checker site and serves it as static files.
# The new version is at / (cut over 2026-12-06 after it beat the submitted version with two blind judges, twice).
# The submitted version (tag deploy-r4, unpacked to _old/ by scripts/stage.sh) stays at /x/rb/ for blind comparison.
FROM node:22-alpine AS build
WORKDIR /app
COPY . .
RUN node scripts/build-site.mjs && if [ -d _old ]; then (cd _old && node scripts/build-site.mjs); fi

FROM nginx:1.27-alpine
COPY deploy/default.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/site /usr/share/nginx/html
COPY --from=build /app/site /usr/share/nginx/html/preview
# Blind side-by-side judging: the same two versions under neutral paths.
COPY --from=build /app/site /usr/share/nginx/html/x/ka/
COPY --from=build /app/_old/site /usr/share/nginx/html/x/rb/
EXPOSE 8080
