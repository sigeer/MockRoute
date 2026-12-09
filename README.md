# MockRoute

拦截浏览器 HTTP(S) 请求并返回配置好的 Mock 数据；未命中规则的请求可按“域名映射”转发到本地或其他环境，否则原样放行。

- Chrome / Edge，Manifest V3
- 默认页面注入模式，拦截页面脚本发出的 `fetch` / `XMLHttpRequest`
- 可选 CDP 模式，覆盖图片、iframe、导航等全部网络请求
- 多场景快速切换，规则有序匹配，首个命中生效
- F12 DevTools 面板，查看被插件处理的请求与响应
- 中文界面

## 快速开始

```bash
pnpm install
pnpm build
```

打开 `chrome://extensions`（Edge 为 `edge://extensions`），开启“开发者模式”，选择“加载已解压的扩展程序”，指向本项目的 `dist` 目录。

## 使用

### 1. 场景与全局开关

Popup 中可：

- 启用/暂停所有拦截
- 切换当前场景
- 查看当前拦截模式，跳转规则管理或设置

同一时刻只有一个场景生效。场景包含规则、域名映射与变量。

### 2. 规则

规则按列表顺序匹配，首个“已启用且命中”的规则生效。

- 匹配方式：精确 `exact`、前缀 `prefix`、通配符 `wildcard`（`*`）、正则 `regex`
- 匹配对象（二选一）：
  - **请求 URL**（默认）：完整 URL，含 scheme、host、path、query
  - **目标域 + 相对路径**：先按域名映射把请求解析为“目标域 + 剩余相对路径”，规则的 `target` 必须与映射的“目标”列一致，再用相对路径（含 query）匹配
- 方法过滤：单选；留空表示全部方法
- 大小写：默认不敏感，可单条规则覆盖

「目标域 + 相对路径」让同一份 Mock 规则复用于多个 `from` 前缀：只要这些前缀映射到同一个目标地址，规则就都生效。未设置 `target` 的旧规则仍按完整 URL 匹配，两种规则可以混用。

动作：

| 动作 | 说明 |
|---|---|
| `mock` | 返回配置的状态码、响应头、响应体、延迟与故障 |
| `forward` | 把请求转发到目标地址（可仅替换前缀并保留原 path+query） |
| `redirect` | 返回或跟随重定向到指定地址 |
| `block` | 模拟网络错误或超时 |

Mock 响应体支持 JSON / 文本 / XML / HTML / 空 / Base64 / 文件（文件存 IndexedDB）。可配置固定或区间延迟、网络错误、超时，以及自动 CORS 响应头。

### 3. 动态数据

响应体、转发目标、重定向地址中可使用模板指令，请求时求值：

```
{{uuid}} {{timestamp}} {{timestampMs}} {{now "yyyy-MM-dd HH:mm:ss"}}
{{randomInt 1 100}} {{randomFloat 0 1 2}} {{randomString 8}} {{randomBool}}
{{pick "a" "b"}} {{counter}}
{{request.method}} {{request.url}} {{request.path}} {{request.query.page}}
{{request.header "Authorization"}} {{request.json "data.id"}} {{var "token"}}
```

`{{var "名称"}}` 读取当前场景的变量。模板不执行任意脚本。

### 4. 域名映射（转发）

在“域名映射”页维护 `from -> to`：

- `from` 必须是完整 URL 前缀，例如 `https://api.example.com/`
- `to` 为目标前缀，例如 `http://localhost:3000`
- 最长前缀优先；剩余的 path + query 会拼接到 `to`
- 仅在没有任何 Mock 规则命中时生效

转发由 Service Worker 以扩展权限发起，绕过页面 CORS；逐跳头与编码头会被清理。

### 5. CDP 全量拦截

在“设置”中把拦截模式切换为 CDP，并按提示授予可选的 `debugger` 权限。

- 可覆盖图片、iframe、导航、Worker 等页面注入模式无法覆盖的请求
- 自动处理 OPTIONS 预检与 CORS
- 浏览器会显示“扩展正在调试此浏览器”提示条
- 如果标签页已打开 DevTools，附加可能失败，扩展会回退并提示
- 同一标签页被其他调试器占用时无法附加

关闭 CDP 模式或暂停拦截后，扩展会从标签页分离。

### 6. 导入 / 导出

- 导出当前场景、全部场景为版本化 JSON（`schemaVersion: 1`）
- 文件型响应可选用 base64 内嵌
- 导入支持“覆盖”与“合并”；合并时会重新生成场景/规则/映射 ID
- 导入前会做基础 schema 与字段归一化校验

### 7. DevTools 面板

打开 F12（DevTools）后，顶部会多出一个 **MockRoute** 标签页，展示被插件处理过的请求：

- 时间、方法、状态码、动作（Mock / 转发 / 重定向 / 阻断 / 映射转发）、命中规则、URL、耗时
- 点击某一条记录，右侧显示响应头、响应体预览（最大 16KB，超出会标注截断）、错误信息和转发目标
- 记录实时更新；每个标签页最多保留 200 条，存放在 `chrome.storage.session`，Service Worker 重启后仍可读取；页面导航、点击“清空”或关闭标签页时清除

限制说明：

- 被 Mock 的请求没有真正经过网络栈，因此**不会出现在原生 Network 面板**，DevTools 面板是它们的替代视图。
- CDP 模式与 F12 自带的调试器会争用同一个标签页，可能无法同时使用；DevTools 面板主要在页面注入模式下使用。
- 只有插件处理过（命中规则或命中域名映射）的请求会被记录；原样放行的请求仍以原生 Network 为准。

## 数据与隐私

- `chrome.storage.local`：场景、规则、设置
- `chrome.storage.session`：DevTools 面板的请求记录
- IndexedDB `mockup-request`：文件响应
- 页面注入模式下，规则快照会下发到页面主世界，页面脚本可以读取 Mock 内容。**不要在页面模式的规则中保存生产密钥。**
- CDP 模式下匹配在 Service Worker 内完成，规则正文不下发页面。
