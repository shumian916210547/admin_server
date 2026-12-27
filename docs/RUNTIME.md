# Node 24 与 Alpine 升级和回退

查阅于 2026-12-26 PST。[上游支持表](https://github.com/nodejs/Release/blob/main/schedule.json)中 20.x 已结束支持。[24.24.0 安全发布](https://nodejs.org/en/blog/release/v24.24.0)是本批测试基线。Parse Server 9.11.0 和 Vite 8.4.6 的 engines 均覆盖它。应用 CI、构建机和容器统一使用 24.24.0，开发允许之后的 24.x。checkout/setup-node 的 action 运行时与应用分开维护。锁文件只更新根项目 engines，保留所有依赖解析。

## 可重放验收

在有 BuildKit 的受信任 Docker 主机运行。只使用自己构建的镜像，脚本仅接受本地标签，使用容器内随机合成凭据、未发布端口的 internal 网络和非 root PostgreSQL，结束后回收本次容器、网络与测试卷。下面三次运行分别检查默认目录、按 UID 挂载和新建命名卷。

```sh
docker pull postgres:17-alpine
docker build -t admin-local:verify .
npm run test:docker -- admin-local:verify default --media
npm run test:docker -- admin-local:verify mounted --media
npm run test:docker -- admin-local:verify volume --media
```

镜像使用原始 CMD `node app.js»、NODE_ENV=production、node 身份。脚本核对 /healthz、/api/readiness、认证 Cookie 标志、CSRF 拒绝、随机对象上传和按字节下载、登出失效、SIGTERM 零退出。使用本机回环 HTTP 验证反向代理后方的应用，未验证公网 TLS。FFmpeg、libx264 和 ffprobe 在该用户下生成并识别测试片段。实体摄像机、跨网段部署、长时容量、ONLYOFFICE 单独验收。FFmpeg 及其编解码器增加镜像体积与维护面，分发前检查所用 Alpine 包许可与更新。

## 存储与回滚

1. 备份配置、数据库、协同源文件和版本、上传及录像目录，保留可恢复的旧镜像和 Web 产物。默认层可写但随容器删除而丢失。持久化 `--mount type=volume,src=admin-files,dst=/app/resources»。日志按需单独挂载。不要把运行时数据复制进构建上下文。
2. 镜像内 /app 和源码由 root 持有，node 只能读取源码。resources 和 logs 为 1000:1000、0700。绑定挂载、已有卷或自定义存储路径会遮盖原权限，须在宿主按映射后的 UID/GID 预建并核对读写，包含 .tmp、cameras、collab。不要递归修改未知目录或将应用改为 root。
3. 先在隔离库按 README 执行所需迁移，再用原有受控配置更新 API 和 Web。此运行时改动不写业务表，也不开放内部 Parse 端口。失败时先恢复静态资源，再恢复此前验证过的镜像和原卷。1.4.0 的裸镜像缺少默认可写目录，回退时也要挂载可写存储。回退仅作应急。
