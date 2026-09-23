# Dockerfile - 容器化部署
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

# ============================================================================
# 数据目录（P0-1）—— 这一节是上线阻断项的修复，别删
# ----------------------------------------------------------------------------
# 整片荒原（角色档案 / 粮仓 / 兽群 / 编年史 / 逝者名录）都在 server/.data。
# 原先镜像**没有**声明任何卷，而容器的可写层是临时的 ⇒
#   重新部署 / 缩容到零 / 实例被回收 ⇒ .data 连同全部存档一起消失。
# 对一款「1:1 真实时间、因果如实流逝」的游戏，这等于世界重置。
#
# VOLUME 只是"声明"，Docker 会为它建匿名卷；**真正可靠的是把宿主机/云盘目录
# 挂到它上面**（-v /data/mud:/app/server/.data），此时匿名卷会被覆盖。
# 云平台（Cloud Run / TKE）请挂持久卷（如 CFS / PVC）并指向同一路径。
# ============================================================================
ENV MUD_DATA_DIR=/app/server/.data
VOLUME ["/app/server/.data"]

# 暴露端口（容器内默认 3000；云平台通过 PORT 环境变量覆盖时仍需暴露该端口）
EXPOSE 3000

# 启动命令
CMD ["node", "server/index.js"]
