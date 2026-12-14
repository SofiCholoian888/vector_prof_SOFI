# Внутренний сервис OOD: независимый Python-runtime, не Next.js.
FROM python:3.12.14-slim@sha256:f77ac9e44ae96ef2c90b8053ea08c31f8be030f824196b0ae4db6d462c84e51f
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
COPY ml/ood/requirements.txt ml/ood/requirements.txt
COPY ml/ood/runtime-requirements.txt ml/ood/runtime-requirements.txt
RUN python -m pip install --no-cache-dir --only-binary=:all: -r ml/ood/runtime-requirements.txt
COPY ml/ood/research/serve.py ml/ood/research/train.py ml/ood/research/corpus.py ml/ood/research/scenarios.py ml/ood/research/context_features.py ml/ood/research/schema.json ml/ood/research/
COPY ml/ood/research/mixed/results/classifier.joblib ml/ood/research/mixed/results/model.manifest.json ml/ood/research/mixed/results/
COPY backend/data/export/navigator.json backend/data/export/navigator.json
ARG VECTOR_BUILD_REVISION
LABEL org.opencontainers.image.revision=$VECTOR_BUILD_REVISION
USER 65534:65534
EXPOSE 8090
CMD ["python", "ml/ood/research/serve.py", "--host", "0.0.0.0", "--port", "8090", "--artifact", "ml/ood/research/mixed/results"]
