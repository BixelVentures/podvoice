# Supervisor 2026.04.0+ no longer auto-injects BUILD_FROM, so we declare an
# explicit ARG default. CI builds with `docker buildx --platform linux/arm64`
# (home-assistant/builder is deprecated). See PLAN.md §6 B.3 / §11.
ARG BUILD_FROM=ghcr.io/home-assistant/aarch64-base-python:3.12-alpine3.21
FROM ${BUILD_FROM}

ARG PODVOICE_GIT_SHA=unknown

ENV LANG=C.UTF-8 \
    PYTHONUNBUFFERED=1 \
    PODVOICE_GIT_SHA=${PODVOICE_GIT_SHA}

WORKDIR /app

# `flac` = the reply-audio encoder. The Voice PE's on-device micro_decoder rejects our
# streaming WAV at file-type detection ("Could not determine audio file type") but decodes
# FLAC natively (it's what HA sends the device for TTS). We pipe the reply PCM through the
# flac CLI (see reply.encode_flac) so the announce path actually plays out loud.
RUN apk add --no-cache flac

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY gatekeeper/ ./gatekeeper/
# The matching Home Assistant integration (custom_components/podvoice) is a named build context:
#   docker buildx build --build-context integration=./custom_components/podvoice ./podvoice
COPY --from=integration . /integration/podvoice/
RUN python -m gatekeeper.integration_install --check
COPY run.sh /run.sh
RUN chmod a+x /run.sh
RUN python -c "import gatekeeper.__main__, gatekeeper.thin, gatekeeper.openai_live, gatekeeper.talk, gatekeeper.audio_trace, gatekeeper.audio_analysis, gatekeeper.eval_harness"
# Bind every physical trace to the actual completed image payload, including the
# base image, Python runtime, installed wheels and FLAC binary. Volatile runtime
# mounts are excluded by the deterministic builder.
RUN python -m gatekeeper.build_identity --write /app/runtime-artifact.sha256

CMD ["/run.sh"]
