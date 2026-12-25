# The Python API as a Cloudflare Container. The build context is the repo root.
#
# Wrangler pipes this file to `docker build -f -`, so a Dockerfile.dockerignore
# beside it is never read. The COPY lines below are the allow-list instead:
# they name each file type taken, and BuildKit sends nothing else from the repo.
FROM python:3.12-slim-trixie

ENV PYTHONUNBUFFERED=1
WORKDIR /app

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt uvicorn==0.34.0

# api/ and lib/ must stay side by side: the functions find lib/biwa from there.
COPY api/*.py api/
COPY api/lib/*.py api/lib/
COPY lib/biwa/*.py lib/biwa/*.json lib/biwa/
COPY cloudflare/api/server.py ./
# Compiled now, because the user below cannot write here and a cold start is
# mostly imports.
RUN python -m compileall -q api lib server.py && useradd --no-create-home api

USER api
EXPOSE 8080
CMD ["python", "server.py"]
