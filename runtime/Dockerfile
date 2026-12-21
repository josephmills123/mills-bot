FROM node:20-bookworm

ARG HOST_UID=1001
ARG HOST_GID=121
ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 python3-pip python3-venv python3-dev build-essential \
    git openssh-client sshpass curl wget ca-certificates bubblewrap ffmpeg imagemagick jq zip unzip poppler-utils \
    && rm -rf /var/lib/apt/lists/*

RUN ln -sf /usr/bin/python3 /usr/local/bin/python \
    && ln -sf /usr/bin/pip3 /usr/local/bin/pip \
    && python3 -m pip install --break-system-packages --no-cache-dir yt-dlp \
    && if ! getent group "${HOST_GID}" >/dev/null; then groupadd --gid "${HOST_GID}" mills; fi \
    && if ! getent passwd "${HOST_UID}" >/dev/null; then useradd --no-log-init --create-home --uid "${HOST_UID}" --gid "${HOST_GID}" mills; fi

WORKDIR /work
USER ${HOST_UID}:${HOST_GID}
