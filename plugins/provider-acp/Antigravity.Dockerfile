FROM node:22-bookworm@sha256:7c400d78797d8cbe3f6bb21d2227b86af4cd24b0014cc9f62ff989cc16de988e
COPY agy.tar.gz /tmp/agy.tar.gz
RUN echo "040fbdca9f8baac95744e03d5861229745861d694ef59c5c52d24b9fc430e31f99f3a355debac8692dde8a9f260e2a85842c9611d0df4dc52cf92149b3ec1b3b  /tmp/agy.tar.gz" | sha512sum -c - && tar -xzf /tmp/agy.tar.gz -C /usr/local/bin antigravity && chmod 755 /usr/local/bin/antigravity && rm /tmp/agy.tar.gz && mkdir /workspace && chown node:node /workspace
USER node
ENV HOME=/home/node
WORKDIR /workspace
ENTRYPOINT ["/usr/local/bin/antigravity"]
CMD ["acp"]
