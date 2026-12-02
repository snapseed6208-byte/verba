# 在 Cloudflare Workers 自部署

本地预览直接执行 `npm start`。自部署用于启用个人云同步、语音合成和 Workers AI，并继续在同一实例上提供前端页面。

## 准备配置

需要 Node.js 24+、自己的 Cloudflare 账户及 Workers 部署权限。配置模板使用 Durable Objects 的两个 SQLite 类，以及 Workers AI 绑定。

```powershell
Copy-Item wrangler.example.toml wrangler.toml
npx.cmd --yes wrangler@4.165.0 login
npx.cmd --yes wrangler@4.165.0 whoami
npm.cmd run check
npx.cmd --yes wrangler@4.165.0 deploy --dry-run
```

macOS / Linux 用 `cp` 复制，并用 `npx`、`npm` 执行相同命令。在 `wrangler.toml` 选择自己的 Worker 名称，并在 Cloudflare 中核对目标账户再发布。保持已有实例的 Worker 名称和 Durable Object 迁移标签连续。 [Wrangler 部署文档](https://developers.cloudflare.com/workers/wrangler/commands/workers/#deploy)

## 部署和启用云功能

确认目标后运行 `npx wrangler@4.165.0 deploy`。首次部署完成后，使用 Cloudflare 的 Secrets 配置以下值，或运行相应的 `wrangler secret put <NAME>` 并在本机交互输入。

| Secret | 用途 |
| --- | --- |
| `APP_PASSWORD` | 个人访问口令，至少 24 个字符 |
| `SESSION_SECRET` | 签名登录会话，至少 32 个字符 |
| `MINIMAX_API_KEY` | 可选，MiniMax 语音合成 |
| `DASHSCOPE_API_KEY` | 可选，百炼 CosyVoice 语音合成 |

- **个人同步和 AI。** 登录后选择开启同步。AI 精读和本地视频转录使用模板中的 `AI` 绑定。转录仅处理用户主动提交的音轨，并可能消耗账户额度。
- **语音合成。** 模板默认使用 MiniMax Turbo。部署者可在 `public/shared.mjs` 的 `VOICE` 中选择自己账户可用的音色。若改用 CosyVoice，先按百炼文档为 `COSYVOICE_MODEL` 准备音色，把正确的音色 ID 填入 `COSYVOICE_VOICE`，并去掉模板中强制选择 MiniMax 的 `TTS_PROVIDER`。修改音色后要重新部署。 [MiniMax 系统音色与示例](https://platform.minimax.io/docs/api-reference/speech-t2a-websocket) · [CosyVoice 音色](https://help.aliyun.com/zh/model-studio/cosyvoice-voice-list)
- **用量与访问。** 自部署者承担所用云服务的用量。当前登录和云同步面向个人或自己的设备，所有使用同一口令的用户共享服务器上的个人空间。公开展示可以开放页面，同时只让可信设备持有口令。

不要把密钥、口令和账户配置提交到仓库。浏览器数据按发布网址区分，在新网址使用时可以通过原跟读页的稿件导出与导入迁移。 [Cloudflare Secrets](https://developers.cloudflare.com/workers/configuration/secrets/)
