# Внутренний сервис OOD: независимый Python-runtime, не Next.js.
FROM python:3.12.14-slim
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
COPY ml/ood/requirements.txt ml/ood/requirements.txt
COPY ml/ood/runtime-requirements.txt ml/ood/runtime-requirements.txt
RUN python -m pip install --no-cache-dir --only-binary=:all: -r ml/ood/runtime-requirements.txt
COPY ml/ood/research ml/ood/research
COPY backend/data/export/navigator.json backend/data/export/navigator.json
USER 65534:65534
EXPOSE 8090
CMD ["python", "ml/ood/research/serve.py", "--host", "0.0.0.0", "--port", "8090", "--artifact", "ml/ood/research/mixed/results"]
