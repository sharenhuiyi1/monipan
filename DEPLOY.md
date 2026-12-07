# 部署到云（电脑关掉也能玩）

云上跑起来之后，链接就跟你这台 Mac 没关系了。下面三种都是免费额度够六七个人用的，按「国内能打开」从高到低排。

## 方案 A：Hugging Face Spaces（不用信用卡，推荐）

1. 打开 https://huggingface.co/join 注册（邮箱即可，免费，不用卡）
2. 登录后点右上头像 → **New Space**
3. 填：
   - Space name：`futures-sim`（随便起）
   - **SDK 选 `Docker`**
   - Hardware 选 `CPU basic · 2 vCPU · 16GB`（免费）
   - Visibility 选 **Public**
4. 建好后进 **Files** 页 → **Add file → Upload files**，把本文件夹里的这些拖进去：
   ```
   Dockerfile
   package.json
   server.mjs
   README.md
   public/          ← 整个目录（index.html / app.js / app.css / engine.js / chart.js）
   ```
5. 等 2–3 分钟构建，页面顶部出现 **App** 标签就活了。

链接长这样：`https://你的用户名-futures-sim.hf.space`

> 免费额度：CPU 基础版不休眠，每月够用。七八个人完全没问题。

## 方案 B：Zeabur（要 GitHub 账号，香港节点，国内速度好）

1. 把本文件夹推到自己的 GitHub 仓库（`git init && git add . && git commit -m init && git push`）
2. 打开 https://zeabur.com 用 GitHub 登录 → **New Project** → 选 **Hong Kong** 区域
3. **Add Service → Git → 选那个仓库**，平台自动识别 Dockerfile
4. 部署完在 **Networking** 里点 **Generate Domain**，拿到 `xxx.zeabur.app`

## 方案 C：Render（要 GitHub 账号，免费版会休眠）

1. 推到 GitHub → https://render.com 用 GitHub 登录
2. **New → Web Service** → 选仓库 → Runtime 选 **Docker**
3. 免费套餐即可，部署后给 `https://xxx.onrender.com`
4. 注意：免费版 15 分钟没人访问会睡眠，醒来要 30 秒

## 云上跑和本机跑的区别

| 项 | 本机 | 云上 |
|---|---|---|
| 电脑关机 | 链接失效 | **继续在线** |
| 排行榜数据 | 内存 + `data/players.json` | 内存，重启清空（每个人下次打开自动重新上榜） |
| K 线历史 | 落盘 `data/candles.json` | 内存，重启后重新用分时数据回填 |
| 行情源 | 同一套 | 同一套（云端出口 IP 访问新浪/OKX） |
| 成本 | 0 | 免费额度内 0 |

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | 8901（本机）/ 7860（容器） | 监听端口 |
| `HOST` | 127.0.0.1 | 容器里必须是 `0.0.0.0` |

健康检查：`GET /health` 返回品种数、玩家数、运行时长。
