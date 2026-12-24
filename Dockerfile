FROM node:24-slim AS web
WORKDIR /src
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM python:3.11-slim
RUN useradd -m -u 1000 user
WORKDIR /home/user/app
COPY requirements.txt .
RUN pip install --no-cache-dir 'torch>=2.6,<3' --index-url https://download.pytorch.org/whl/cpu && pip install --no-cache-dir -r requirements.txt
COPY --chown=user:user server server
COPY --chown=user:user scripts scripts
COPY --chown=user:user --from=web /src/dist dist
USER user
ENV FOLIO_DEVICE=cpu FOLIO_PUBLIC_SPACE=0
EXPOSE 7860
CMD ["python","-m","uvicorn","server.app:api","--host","0.0.0.0","--port","7860","--no-access-log"]
