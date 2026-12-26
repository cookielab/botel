# Needs the archive of `mise run release:archive` in build/ for each architecture that it is built for.
FROM --platform=$BUILDPLATFORM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS files
ARG TARGETARCH
COPY build/botel-*-linux-$TARGETARCH.tar.gz /botel.tar.gz
RUN mkdir -p /image/opt/botel /image/usr/local/bin /data \
  && tar -xzf /botel.tar.gz -C /image/opt/botel --strip-components=1 \
  && ln -s /opt/botel/botel /image/usr/local/bin/botel

FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979
LABEL org.opencontainers.image.title="Botel" \
  org.opencontainers.image.description="Small and efficient OTEL collector for Agents" \
  org.opencontainers.image.source="https://github.com/cookielab/botel" \
  org.opencontainers.image.licenses="MIT"
COPY --from=files /image/ /
COPY --from=files --chown=1000:1000 /data /data
ENV BOTEL_OTEL_HOST=0.0.0.0 BOTEL_RUNTIME_DIR=/data
USER 1000:1000
VOLUME /data
EXPOSE 27686
ENTRYPOINT ["botel"]
CMD ["server"]
