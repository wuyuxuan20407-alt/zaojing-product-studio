# 造景 · 商品图 Agent

一个原生商品图创作工作台：上传一张商品照片，在同一输入区选择参数，通过 Chat 流查看生成步骤和图片墙。没有 Dify iframe。

## 本地运行

要求 Node.js 22 或更高版本。

```sh
cd zaojing-product-studio
npm install
npm run configure
npm run dev
```

打开 <http://localhost:3000>。已配置过密钥的电脑可以跳过 `npm run configure`。前后端由同一个 Node 服务提供，无须另开开发端口、构建前端或配置 CORS。

首次在另一台电脑运行时，先执行 `npm run configure`，在终端隐藏输入 Dify App API Key。配置完成后启动服务。

仓库包含代码和页面使用的示例商品图；密钥、`.local/` 任务记录、`output/` 生成成片及其他本地商品照片不会提交。

## 如何验收

1. 打开页面，上传文件夹里的 `KOPICUPBLUE_1000-x-1000px_NOFRAME-800x800.jpg`，或点击「试试这张商品照」。上传区显示优化后的体积与尺寸。
2. 默认参数是 `1:1`、`两种都要`、`2 张`。尺寸提供 `1:1 / 3:4 / 4:3 / 2:3 / 3:2 / 16:9 / 9:16`；场景提供 `两种都要 / 纯商品展示场景 / 人机交互场景`；数量限制为 1–4。
3. 可输入背景、光线等补充要求。点击「生成图片」后，查看上传、分析、构思、生图、保存等实际步骤与已用时间。点击「查看实时步骤」展开记录。
4. 生成中刷新网页，应该恢复同一任务，不会重新调用生图接口。生成按钮会在任务运行期间禁用。
5. 完成后图片以双列图片墙显示；点击图片放大，点击「下载」保存原图。可点击「用这张商品图继续创作」恢复参数。
6. 上传大于 3 MB 的照片，确认自动压缩后小于 3,000,000 字节。也支持 HEIC/HEIF 转 JPG、拖放和粘贴图片。
7. 打开浏览器开发者工具，页面只访问本地 `/api/`；请求头、页面 JS、HTML 中都不含 Dify App API Key。访问 `/.env.local`、`/server.mjs` 或 `/.local/dify-key.enc` 会返回 404。

用户要求不写自动化测试，因此这里只做语法检查与真实浏览器操作验收。`npm run check` 检查 JS 语法，不会调用 Dify 或生成图片。

## 已完成的实际验收

- 使用文件夹中的蓝色随行杯照片，真实调用 Dify 生成了两张 2048 × 2048 PNG：桌面商品展示与手持生活场景。生成用时约 136 秒。
- 第一轮 Dify 同时返回部分节点异常；已补上兼容处理，并从同一会话恢复了两张完整图片，没有重复生图。
- 修复后再次从页面提交 `3:4 / 纯商品展示场景 / 1 张`，直接完成生成和保存，用时 172 秒，无需恢复；结果为 `output/blue-cup-portrait-3x4.png`。Dify 仍返回 `partial-succeeded`，页面保留图片并显示上游部分节点异常提示；没有修改你的 Dify 工作流。
- 尺寸复核发现 Dify 工具忽略了 `ratio`，3:4 请求仍返回 2048 × 2048 方图。服务端现在会检查实际尺寸：不符时用柔和背景扩展画布，完整保留主体，得到准确的所选比例。3:4 验收文件为 **1536 × 2048**；未适配的方形原图保存在 `output/blue-cup-portrait-original.png`，页面也提供「原图」下载。该处理是本地尺寸适配，不是 AI 扩图；要直接生成符合比例的完整场景，需要在 Dify 的「编辑图像」节点中绑定尺寸参数。
- 已用同一成片核对全部七种比例的本地适配结果：2048×2048、1536×2048、2048×1536、1364×2046、2046×1364、2048×1152、1152×2048。3:4 适配图与未适配原图均已通过网页实际下载验证。
- 通过页面分别点击下载，确认下载文件与服务端原图 SHA-256 完全一致。验收副本在 `output/blue-cup-scene-01.png` 和 `output/blue-cup-scene-02.png`，浏览器下载文件也已保存到本机 Downloads。
- 用商品图制作的 HEIC 格式验收副本在浏览器转换成功；10.35 MB 的 6000 × 6000 PNG 被压缩到 465 KB、2560 × 2560。
- 生成中刷新页面恢复了原任务。390px 手机宽度和 1440px 桌面宽度均无页面或工具栏横向溢出。图片放大和关闭正常，浏览器未报告 JS 错误。
- 密钥文件和服务端源码的 HTTP 访问均返回 404，跨站 POST 返回 403；前端文件无明文 App Key，敏感配置文件权限为 600。

## Dify 接口接入

已通过 `GET /info` 确认应用名称为「造景师」、模式为 `advanced-chat`，并用 `GET /parameters` 读取真实字段。

- 服务端先调用 `POST /files/upload`，使用 `multipart/form-data`，传入 `file` 和同一用户标识 `user`。
- 再调用 `POST /chat-messages`，使用 `response_mode: "streaming"`。
- `inputs` 严格对应应用配置：`product_image` 是 `{ type: "image", transfer_method: "local_file", upload_file_id }`；`ratio` 和 `scene` 为字符串，`count` 为数字。
- 商品图属于必填的 `product_image` 输入变量，而不是聊天附件。应用的聊天附件开关关闭，也不影响此上传方式。
- 补充文字和生成要求放在 `query` 中。每组图片创建独立 Dify 对话，避免上一件商品的上下文影响下一次生成。
- 解析 `node_started`、`node_finished`、`message`、`message_replace`、`message_file`、`workflow_finished`、`message_end`、`error` 事件。SSE 解析支持跨网络块、UTF-8 字符和 CRLF。
- 从消息附件、工具输出、最终输出和 Markdown 图片中识别结果；后端下载并保存原图。没有图片、数量不匹配、工作流失败、流提前结束均会明确提示，不把文字回复当生成成功。
- 若 Dify 返回 `partial-succeeded`，保留已生成图片并提示部分节点异常；若下载失败或断流，点击「重新获取已有结果」通过 `GET /messages` 获取新的图片签名并恢复下载，不重新调用生图。图片按源地址和内容哈希去重。

官方文档：

- [Chatflow API 总览](https://docs.dify.ai/en/api-reference/guides/chatflow)
- [发送聊天消息](https://docs.dify.ai/en/api-reference/chat-messages/send-chat-message)
- [上传文件](https://docs.dify.ai/en/api-reference/files/upload-file)
- [获取应用参数](https://docs.dify.ai/en/api-reference/applications/get-app-parameters)
- [流式响应](https://docs.dify.ai/en/api-reference/guides/streaming)
- [密钥只能保存在后端](https://docs.dify.ai/en/api-reference/guides/get-started)

## 密钥保护

前端加密不能保密：浏览器若同时拿到密文和解密方法，仍可还原。因此本项目将 API Key 完全隔离到服务端，并额外使用 AES-256-GCM 做本地静态加密：

- `.local/dify-key.enc`：密文、随机 IV 和认证标签。
- `.env.local`：独立的 256 位解密密钥 `DIFY_ENCRYPTION_KEY`，不存储明文 Dify Key。
- 服务端启动时解密，仅在调用 Dify 时添加 `Authorization` 请求头。
- 两个敏感文件权限均为 `600`，由 `.gitignore` 排除；静态文件使用明确允许列表，不允许读取工作区任意文件。
- 日志和用户错误消息会遮盖 App Key，不返回底层请求头。

这层加密保护静态密钥文件；如果整台电脑或服务端环境本身失陷，同时拿到密文和主密钥，仍可解密。未来部署时，应将主密钥放入部署平台 Secret 管理，而不是随代码打包。

## 实现和数据

- `server.mjs`：本地 HTTP 服务、输入校验、任务管理、进度 SSE、图片保存与下载、同源限制。
- `lib/dify.mjs`：密钥解密、Dify 请求、流式解析、图片结果识别。
- `lib/images.mjs`：通过 sharp 检查生成图片的真实宽高；比例不符时保留完整原图，以柔和背景适配目标画布，另存原始成片。
- `public/`：原生 HTML、CSS、JavaScript；响应式布局，输入、进度、图片预览和历史记录。
- `public/compress.js`：浏览器端校正方向、重编码去元数据，最长边缩到 2560，逐级降低 JPEG 质量，必要时继续缩小尺寸，直到低于 3 MB。
- `heic-to@1.6.7`：仅遇到 HEIC 时延迟加载的浏览器转换库。采用其 CSP 版本，不把照片发给额外的转换服务。依赖保留原 LGPL-3.0 许可。
- `.local/jobs/`：当前机器上的任务、商品原图和生成结果。浏览器通过 HttpOnly 签名 Cookie 隔离记录；更换浏览器或删除 Cookie 不会自动显示之前的记录。

默认仅监听 `127.0.0.1:3000`，用于本机验收。上传入口同时在客户端和服务端限制图片大小、格式、尺寸选项和数量；同一浏览器同时只允许运行一个任务，整体最多两个。任务超时为 8 分钟，断开页面不会停止服务端任务；若服务进程重启，未完成任务标记为中断。

本地应用不包含公网账号系统或生产部署。更改服务端代码后需重启 `npm run dev`；只改页面文件时刷新浏览器即可。
