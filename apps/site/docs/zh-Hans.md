# 开始第一次对话

先发送一个问题，再在同一对话里换个模型追问。请准备好常用的 AI 服务账号或 API 密钥。

## 选择使用环境

- **在自己的电脑上使用**：[下载桌面版](#download)。无需 Magi 账号就能在本机保存对话和文件。
- **跨设备使用**：[打开 Magi Cloud](https://cloud.magi.bvlt.run/) 并登录。只要在同一云服务器上使用相同账号，即使电脑关机也能继续对话。

> 即使对话保存在本地，发送给远程 AI 的内容仍由服务商处理。添加附件前先检查左下角的服务器名称。

## 连接模型

1. 打开左下角的 **设置 → 提供商**。
2. 在 Google、Anthropic 或 OpenAI 等服务商旁选择 **连接**。
3. 输入 API 密钥或按提示完成登录。确认显示 **已连接**，然后关闭设置。

登录方式和费用请参阅[连接提供商](#providers)。

## 发送第一条消息

打开 **新对话**，点击输入框下方的模型名称。例如，选择 Gemini 并发送：

```text
帮我安排一次安静的京都秋日三日游，每天只逛一个区域。
```

![新对话界面，左侧栏有设置，输入框下方有模型选择器](../public/guides/start-zh-Hans.webp)

等回复完成，在同一对话里选另一个模型，问“如果第二天下雨，我该去哪儿？”新模型可以参考之前的行程。只有一个模型时也可以直接追问。

# 连接提供商

登录 Magi 后，对话保存在所选账号下。要获得模型回复，还需要在当前服务器上连接模型提供商。

## 使用 API 密钥

在 **设置 → 提供商** 中搜索服务商名称，选择 **连接**，将服务商签发的密钥粘贴到 API 密钥栏并完成连接。

- GPT：[OpenAI Platform](https://platform.openai.com/api-keys)
- Claude：[Anthropic Console](https://console.anthropic.com/settings/keys)
- Gemini：[Google AI Studio](https://aistudio.google.com/apikey)

![提供商设置中的默认模型、网络研究和模型提供商](../public/guides/providers-zh-Hans.webp)

> 像保护密码一样保护 API 密钥。不要把密钥写进对话或问题报告。如果泄露，请在服务商处撤销密钥并用新密钥重新连接。

## 使用 ChatGPT 账号

在 OpenAI 连接窗口中选择可用的登录方式。本地浏览器登录需要在运行 Magi 的电脑上完成。云端和手机上请选择设备授权，在 OpenAI 授权页面输入 Magi 显示的代码。

## 默认模型和费用

选择 **默认模型** 并点击 **保存默认模型**，新对话会使用该模型。已有对话保留上次使用的模型。

账号登录和 API 密钥对应的模型列表、计费规则可能不同。请在服务商处查询用量限制。生成标题、搜索和 MAGI 评审可能产生额外费用。

# 对话和附件

想换个角度看问题时，可以切换模型。原有消息、文件和引用会保留在对话中。

## 切换模型

点击输入框中的模型名称，或在 Mac 按 `⌘ + '`，在 Windows 和 Linux 按 `Ctrl + '`。搜索后用方向键和回车键选择。进行中的调用由原模型完成，从下一次调用开始使用新模型。

长对话可能超过模型的上下文上限。部分旧消息会从本次请求中省略，但仍保留在已保存的记录里。

## 针对文件提问

用附件按钮或拖放添加最多 16 个文件，也可粘贴图片。选中文件后会立即上传到当前服务器。发送前请确认状态。

- 文本、Markdown 和包含文字的 PDF 每个最多 25 MiB。扫描版 PDF 需先做文字识别。
- 支持视觉的模型接受最多 20 MiB 的图片。支持视频的 Gemini 模型默认接受最多 20 MB 的视频。
- 图片和视频原件默认 24 小时后过期。请另存一份。

## 迁移对话

在 **设置 → 导入与导出** 中选择 **导出归档**。切换到目标服务器后，选择 **恢复归档** 并打开 `.magi` 文件。提供商需要在目标服务器上单独连接。Markdown 和 JSON 导出仅供阅读。

# MAGI 评审

做重要决定之前，让三个智能体分别检查依据、实际影响和备选方案。

## 设置评审会

在已完成的回复下选择 **使用 MAGI 评审 → 设置 MAGI**，或打开 **设置 → Magi**。为每个角色指定模型，然后点击 **保存评审会**。三个角色可以使用同一个模型。

## 三种视角

- **MELCHIOR** 检查依据和逻辑。例如，建议的公交时刻表是否最新？
- **BALTHASAR** 关注目标和实际后果。想要安静度假，路上的时间会不会太长？
- **CASPER** 寻找隐藏假设和其他方案。下雨天有哪些室内去处？

## 查看结果

在回复下点击 **使用 MAGI 评审**。如果三个智能体一致同意，回复保持原样。若提出重要疑虑，Magi 会尝试修改一次并重新评审。你可以查看原文和仍然存在的分歧。

> 评审会额外调用模型。即使意见一致，票价和时刻表等细节仍需核对原始来源。

# 网络研究

知道要读哪一页时，直接粘贴网址。还在收集资料时，可以请 Magi 搜索并比较来源。

## 准备搜索

本地搜索无需单独的密钥。使用云端时，请在 **设置 → 提供商 → Exa** 中连接自己的搜索 API 密钥。按网址读取公开页面无需搜索密钥。

## 请求比较

```text
查找周末从京都市中心到大原的公交信息。对比运营方公告和旅游指南，
附上各自的链接和最后更新日期。
```

如果出现 **研究代理** 卡片，打开即可查看搜索词、读取的页面、错误和引用。记录为只读，追问时请回到原对话。

## 检查来源

打开引用链接核实日期和适用范围。搜索服务会收到搜索词，网站可以看到访问设备的 IP 地址。连接到云账号的桌面端也可能负责读取页面。

# 指令和记忆

可以直接写下对回复的长期要求，也可以检查并删除 Magi 记住的偏好。

## 编写指令

打开 **设置 → 指令**，输入可反复使用的要求，例如“请用表格列出行程时间和费用”，然后点击 **保存指令**。仅与本次旅行有关的日期可以写在对话里。

## 暂停自动记忆

**自动记忆** 默认开启。关闭后会暂停保存和使用偏好，已经保存的条目仍会保留。

## 删除偏好

点击条目旁的 **忘记** 并确认。历史消息和已发送给提供商的内容不会改变。请在每台服务器上分别检查。

# MCP 连接

通过 MCP 可以在对话中使用外部服务的工具。工具参数会发给服务商，执行结果会发给所选模型。

## 连接 OpenFolio

选择 **设置 → MCP → OpenFolio → 连接**。在浏览器里确认项目和权限，授权后将八位代码输入 Magi 的确认框。已授权的读取会自动执行。

## 添加其他服务

在 **远程 MCP 服务器** 下输入服务商提供的 HTTPS 端点。如有需要，在专用栏中填写 Bearer 令牌。只有在信任服务器能正确识别只读工具时才允许自动使用。连接后检查工具权限。

## 批准和断开

批准修改或发布之前，请核对目标和要发送的内容。预览和自动读取也可能在批准前发送数据。**断开连接** 不会删除已发送到外部服务的数据。

# 桌面和移动设备

要在两台设备上看到相同的对话，服务器地址和登录账号必须一致。

## 安装桌面版

在[下载页](#download)，Mac 用户根据“关于本机”中的芯片选择 Apple Silicon 或 Intel。Windows 使用 x64 安装程序。Linux x64 可为 AppImage 添加执行权限或安装 Debian 软件包。

## 安装遇到问题？

- **macOS 无法打开 Magi。** 在苹果菜单的“关于本机”中查看芯片或处理器。Apple M 系列芯片请选择 Apple Silicon 版，Intel 处理器请选择 Intel 版。打开 DMG，将 Magi 拖到“应用程序”文件夹后再启动。如果系统提示文件已损坏，请删除该文件并[从官网下载](#download)。
- **Windows SmartScreen 阻止安装。** 取消安装。在 PowerShell 中输入 `Get-FileHash` 和一个空格，将安装程序拖入窗口，然后按回车键。在 [GitHub 对应版本的发布页](https://github.com/colus001/magi/releases)打开 `SHA256SUMS`，找到同名文件并核对 SHA-256 值。如果不一致，请删除安装程序。
- **Linux 提示没有权限运行 AppImage。** 右键点击文件，在“属性 → 权限”中允许将文件作为程序运行。如果 Debian x64 提示 FUSE 错误，请安装 DEB 软件包。

如果安全警告持续出现，请保持安全防护开启，使用 [Magi 网页版](https://cloud.magi.bvlt.run/)。如果设备由公司或学校管理，请联系管理员安装。

## 在手机上继续

1. 在桌面端用 **切换 Magi 服务器** 选择云服务器地址并登录。
2. 在手机上打开相同地址并使用同一账号登录。在 iPhone 上可从 Safari 的分享菜单添加到主屏幕。
3. 如有需要，请[迁移本地对话](#chat)。仅切换服务器不会自动上传对话。

## 从旧地址重新连接

如果你之前使用 `magi.bvlt.run`，请在桌面端或移动端选择 `https://cloud.magi.bvlt.run` 并用同一账号重新登录。云端对话和附件仍在服务器上，无需恢复归档。

如果安装过网页版，请在浏览器中打开新地址，重新添加到主屏幕。确认对话后再删除旧快捷方式。

## 电脑关机时

手机上的 `localhost` 指手机本身。电脑关机时请使用云端对话。原生 iOS 客户端另有[开发指南](https://github.com/colus001/magi/tree/main/apps/mobile)。

# 自行托管

个人使用可以从 Docker 开始。想在手机上打开同一段对话，可以加上 Tailscale。需要按用户隔离对话和凭据时，请选择云端部署。

## 选择合适的方式

想把安装交给助手，可以复制一条 [AI 智能体提示词](#agent-setup)。手动安装时，请从以下三种方式中选择一种：

- **个人版 Docker**：需要 Git 和 Docker Compose。SQLite 和文件保存在专用卷中。
- **本地运行**：使用 Node.js 和 pnpm，可以直接打开桌面版的数据。
- **云端**：需要持续运行的服务器、域名和 Firebase，服务器和存储可能产生费用。

> 能访问个人服务器的人都能使用其中的对话和提供商连接。请勿直接向公网开放。各种方式的模型使用费均另计。

首次下载源码后，在 `magi` 目录下执行后续命令。

```sh
git clone https://github.com/colus001/magi.git
cd magi
```

## 启动个人版 Docker

使用 Docker Engine 28 或以上版本和最新版 Compose。确认当前目录有 `compose.yaml`，且端口 4121 空闲。首次从源码构建可能需要几分钟。

```sh
docker compose version
docker compose up -d --wait
docker compose ps
curl --fail http://127.0.0.1:4121/api/health
```

当 `personal` 显示 `healthy` 且收到 `{"status":"ok"}` 时，打开 `http://127.0.0.1:4121`。亲自输入密钥或使用支持的设备登录方式[连接提供商](#providers)。无需 Firebase 或 PostgreSQL。

对话、附件和凭据文件默认保存在 `magi-personal_data`。通过[归档](#chat)迁移桌面版对话。使用 `docker compose stop` 停止，`docker compose start` 重新启动。`down -v` 会删除数据。

## 本地运行

准备 Node.js 24.15.0 和 pnpm 10.33.4。若桌面版使用同一数据目录，请先退出。

```sh
pnpm install --frozen-lockfile
pnpm start
```

打开 `http://127.0.0.1:4121`。如需更改[默认存储目录](#privacy)，请在启动前设置 `MAGI_DATA_DIR`。

## 使用 Tailscale 连接手机

以个人版 Docker 为例，将两台设备加入同一个 Tailscale 网络，先把访问权限限制在自己的设备上。将示例地址替换为电脑实际的 Tailscale HTTPS 地址。

```sh
MAGI_LOCAL_ORIGIN=https://your-host.your-tailnet.ts.net docker compose up -d --wait
tailscale serve --bg http://127.0.0.1:4121
tailscale serve status
```

确认显示的地址与设置一致，然后在手机浏览器中打开。把 `MAGI_LOCAL_ORIGIN` 写入仓库根目录的 `.env`，方便下次启动。保持电脑开机。请勿使用对公网开放的 Funnel。

## 准备云服务器

1. 将域名解析到服务器，替换示例中的 `chat.example.com`。
2. 在 Firebase **项目设置 → 常规** 中注册网页应用。在 **Authentication → 登录方式** 中启用 Google 或电子邮件和密码，在**设置 → 已获授权的网域**中添加主机名。
3. 从**项目设置 → 服务账号**下载管理员 JSON。保存在仓库外的私有位置，并确保容器用户（UID 1000）可读。
4. 仅在首次安装时创建配置文件。

```sh
test -e deploy/cloud.env || (umask 077 && cp deploy/cloud.env.example deploy/cloud.env)
```

请亲自在 `deploy/cloud.env` 中填写以下必填项。每条随机生成命令只需在私有终端中运行一次。

- `MAGI_CLOUD_ORIGIN`：不含路径的实际 HTTPS 源地址。
- `MAGI_FIREBASE_API_KEY`、`MAGI_FIREBASE_AUTH_DOMAIN`、`MAGI_FIREBASE_PROJECT_ID`、`MAGI_FIREBASE_APP_ID`：依次填写网页应用配置的 `apiKey`、`authDomain`、`projectId` 和 `appId`。
- `MAGI_FIREBASE_CREDENTIALS_PATH`：管理员 JSON 的绝对路径。Compose 不使用 `MAGI_FIREBASE_SERVICE_ACCOUNT_JSON`。
- `MAGI_POSTGRES_PASSWORD`：`openssl rand -hex 24` 的输出。Compose 会生成数据库地址。
- `MAGI_CLOUD_CREDENTIAL_KEY`：`openssl rand -base64 32` 的输出。请单独加密备份。更换后将无法读取已保存的提供商凭据。

## 启动与验证

```sh
docker compose --env-file deploy/cloud.env -f compose.cloud.yaml config --quiet
docker compose --env-file deploy/cloud.env -f compose.cloud.yaml up -d --build --wait
curl --fail http://127.0.0.1:4124/api/health
```

收到 `{"status":"ok"}` 后，替换域名并将以下配置添加到同一台服务器的 Caddyfile。仅对外开放网页端口 80 和 443。保持 PostgreSQL 和 4124 端口私有。

```caddy
chat.example.com {
    reverse_proxy 127.0.0.1:4124 {
        flush_interval -1
    }
}
```

验证并重新加载 Caddy。检查 `https://chat.example.com/api/auth/config` 中的 `server.origin` 是否与实际地址一致。在[桌面和移动设备](#devices)上登录，确认回复逐步显示、附件可以打开，另一个账号看不到你的对话。

## 更新和恢复

- **个人版**：停止服务器，在加密存储上备份整个卷。切换到确认过的新版本后运行 `docker compose up -d --build --wait`。恢复时使用原版本和新的空卷。
- **云端**：先停止应用，再一起备份数据库和附件。恢复时使用同一 Firebase 项目和加密密钥。

请参考[备份恢复命令和 Nginx 配置](https://github.com/colus001/magi/blob/main/docs/self-hosting.md)和[源码提供要求](https://github.com/colus001/magi/blob/main/docs/licensing.md)。

## 无法连接时

- **端口被占用**：桌面版和个人版默认使用相同端口。若要同时运行，在 `.env` 中设置 `MAGI_API_PORT=4130` 并重新运行 Compose，同时更新浏览器和代理的端口。
- **403**：保留原始 `Host`，确保 `MAGI_LOCAL_ORIGIN` 或 `MAGI_CLOUD_ORIGIN` 与浏览器地址一致。
- **登录失败**：检查 Firebase 授权域名和登录方式。**回复一次性出现**时，在代理上关闭 SSE 缓冲。

# 用 AI 智能体安装

从下面选择一条提示词，复制给能在目标电脑上使用终端的外部 AI 智能体。Magi 聊天无法运行安装命令。

## 首次安装到自己的电脑

个人使用从这里开始。确认目录和端口后再批准操作。

```prompt
请在这台电脑上安装个人版 Magi。先检查 Git、Docker Compose、本地 Docker Engine 28 或以上版本、端口 4121 和已有的 Magi 安装及数据卷。遇到冲突就停下来问我。

将 https://github.com/colus001/magi.git 克隆到新目录，检查 docs/self-hosting.md 和 compose.yaml。如果缺少文件，请停止。告诉我安装目录、版本、端口和存储位置，等我批准后再运行。

用 docker compose up -d --wait 只启动 personal。确认宿主机只绑定 127.0.0.1，/api/health 返回 {"status":"ok"}，首页可以打开。告诉我访问地址、停止和重新启动命令。

不要提升权限或修改已有文件、服务和防火墙。不要索要、读取或输出密钥或密码。我会自己连接提供商。
```

## 从手机访问

个人服务器已能在电脑上打开时使用。请自行登录 Tailscale。

```prompt
我想用自己的手机访问现有的个人版 Magi。请参考 docs/self-hosting.md，以只读方式检查本地端口和已有的 Tailscale Serve 配置。告诉我如何限制为仅自己的设备可访问，并根据实际 HTTPS 地址提出 MAGI_LOCAL_ORIGIN 设置方案。

未经批准不要更改设置或重启。如果已有路由占用，请停止。禁止使用 Funnel、公开端口、更改防火墙、读取秘密文件或索要凭据。说明如何在手机上验证以及如何撤销更改。
```

## 规划多账号云端部署

请替换公开地址。产生费用和对外开放的操作应分别审批。

```prompt
我打算在 https://chat.example.com 部署账号隔离的 Magi Cloud。请查看 https://github.com/colus001/magi 中的 docs/self-hosting.md、compose.cloud.yaml 和 deploy/cloud.env.example，列出服务器、DNS、HTTPS 和 Firebase 的准备步骤。不要公开个人服务器。

现在只制定计划。秘密值由我私下输入。不要读取或输出实际环境文件、管理员 JSON 或凭据。仅使用 config --quiet 验证配置。更改 DNS、付费、部署和重启前分别征得批准。

请包括数据库和附件备份、加密密钥单独保管和恢复步骤。部署后由你检查 /api/health 和 /api/auth/config 的公开地址，我负责验证两个账号的隔离和流式回复。
```

## 安装失败时

只需补充失败的步骤。不要粘贴完整日志或配置文件。

```prompt
请以只读方式诊断 Magi 安装问题。先确认个人版或云端，再查看相应的 Compose 服务状态、端口、/api/health 响应和代理路由。不要读取或输出秘密信息、对话或原始日志。禁止重启、重装、删除卷或重新生成密钥。区分已确认的事实和推测原因，提出最小修改方案、验证和回退步骤。
```

最后按[自行托管](#self-hosting)的步骤验证，并自行[连接提供商](#providers)。

# 隐私和存储

发送敏感材料之前，请检查当前服务器、模型和已连接工具。它们分别处理不同的信息。

## 存储位置

本地对话保存在 SQLite 中，附件保存在单独的文件夹。默认数据目录在 macOS 和 Linux 为 `~/.local/share/magi`，Windows 为 `%LOCALAPPDATA%\Magi`。Magi 不加密本地凭据文件，建议启用磁盘加密。

云端对话按账号存储，不采用端到端加密。运营方管理服务器和备份。服务商凭据加密存储，使用时在服务器上解密。

## 发给模型和工具的内容

所选模型可能收到相关历史消息、文件、指令、记忆和工具结果。切换模型可能将之前的上下文发送给其他服务商，其中也可能包含过去对话的搜索结果。

## 删除和备份

请在每台服务器上分别删除对话和记忆。归档不含配置的凭据，但可能包含对话和原始附件。请妥善保管。账号删除和备份保留期限请咨询服务器运营方。

# 故障排查

先检查左下角的服务器名称和账号。每台服务器都有各自的对话和提供商连接。

## 模型列表为空

在 **设置 → 提供商** 中检查连接并刷新模型列表。若凭据遭拒，请重新连接服务商。也请核对账号用量上限和付款状态。

## 回复中断

查看暂停原因，解决后点击 **继续** 从已保存的进度恢复。**停止** 会取消执行。重新开始之前，检查外部服务中的更改是否已经生效。

## 无法发送文件

检查文件类型、大小和模型支持的输入格式。切换模型后待发送的附件仍会保留。上传失败时需手动重试，原件过期时请重新添加。

## 无法打开 Magi

桌面端与本地服务器不能同时打开同一数据目录。退出另一个实例，不要删除锁文件。[报告问题](https://github.com/colus001/magi/issues)时请说明操作系统和复现步骤，不要附上密钥、原始日志或对话文件。
