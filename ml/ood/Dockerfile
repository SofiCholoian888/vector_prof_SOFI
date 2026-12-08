# Внутренний сервис OOD: независимый Python-runtime, не Next.js.
FROM python:3.12.14-slim
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
COPY ml/ood/requirements.txt ml/ood/requirements.txt
COPY ml/ood/research/requirements.txt ml/ood/research/requirements.txt
RUN python -m pip install --no-cache-dir -r ml/ood/research/requirements.txt
COPY ml/ood/research ml/ood/research
COPY backend/data/export/navigator.json backend/data/export/navigator.json
EXPOSE 8090
CMD ["python", "ml/ood/research/serve.py", "--host", "0.0.0.0", "--port", "8090", "--artifact", "ml/ood/research/mixed/results"]
