# Dockerfile - 腾讯云容器化部署
# 基础镜像：Node.js 22 alpine（轻量，约 200MB）
FROM node:22-alpine

# 设置工作目录
WORKDIR /app

# 先复制 package.json，利用 Docker 层缓存
COPY server/package.json ./server/package.json

# 安装依赖
RUN cd server && npm install --production

# 复制项目源码
COPY server ./server
COPY client ./client

# 暴露端口（容器内默认 3000；云平台通过 PORT 环境变量覆盖时仍需暴露该端口）
EXPOSE 3000

# 启动命令
CMD ["node", "server/index.js"]
