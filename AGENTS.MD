# AGENTS.MD

本文档面向开发者和自动化代理，说明 MockRoute 的构建、测试、结构与维护约定。

## 项目概况

MockRoute 是一个 Chrome / Edge Manifest V3 扩展：

- 页面注入模式：在 MAIN world 中改写 `fetch` / `XMLHttpRequest`，匹配规则后直接构造响应。
- CDP 模式（可选）：通过 `chrome.debugger` + Fetch 域拦截全部网络请求。
- 规则支持精确、前缀、通配符、正则；动作支持 Mock、转发、重定向、阻断。
- 响应体与响应头支持 `{{ }}` 占位符：只允许函数调用与全局变量；自定义函数按场景保存在 `Profile.functions` 中。
- 场景（Profile）包含规则、域名映射、自定义函数与生效域名；插件按页面主机名自动选择场景，只有匹配到场景的页面才启用，空域名场景不会在任何页面生效。域名匹配忽略端口。
- 匹配时先解析域名映射，再用“目标域 + 相对路径”或完整 URL 匹配。
- 运行时数据存于 `chrome.storage.local`，文件响应存于 IndexedDB。
- F12 DevTools 面板展示被插件处理的请求记录。

技术栈：Vue 3 + Vite + TypeScript + Element Plus + Pinia + vue-router（hash）；内容脚本与 Service Worker 使用 esbuild 打包；单元测试 Vitest；E2E 使用 Playwright-core 加载本地构建。

## 常用命令

```bash
pnpm install
pnpm dev        # 监听构建
pnpm build      # 生成 dist/
pnpm typecheck  # vue-tsc --noEmit
pnpm test       # Vitest 单元测试
pnpm zip        # 打包 dist 为 mockroute-<version>.zip
```

E2E：

```bash
pnpm build
pnpm test:e2e       # 页面注入模式冒烟测试
pnpm test:e2e:cdp   # CDP 模式测试
```

默认按顺序寻找 Edge / Chrome。Chrome 品牌版可能禁止 `--load-extension`，可用环境变量指定：

```bash
CHROME_PATH="C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" pnpm test:e2e
```

CDP E2E 会把 `dist` 复制到临时目录，并把 `debugger` 提升为必需权限，避免原生权限弹窗；正式构建仍保持可选权限。

## 发布

发布由 `.github/workflows/release.yml` 自动完成：推送 `v*` tag 时触发，执行类型检查、单元测试、构建和打包，并把 `mockroute-<version>.zip` 附加到 GitHub Release。

1. 同步修改 `package.json` 与 `src/public/manifest.json` 的 `version`（两者必须一致）
2. 提交后打 tag 并推送：

   ```bash
   git tag v0.1.1
   git push origin v0.1.1
   ```

3. 需要重跑时：GitHub Actions → Release → Run workflow，输入**已存在**的 tag

工作流不运行 E2E（依赖带界面的 Chromium），正式发版前建议本地执行 `pnpm test:e2e` 和 `pnpm test:e2e:cdp`。`pnpm zip` 在 Windows 使用 PowerShell，在 Linux/macOS 使用系统 `zip` 命令。

## 目录结构

```
src/
  shared/       类型、匹配引擎、模板、存储、文件、消息协议、日志辅助
  background/   Service Worker：消息路由、转发器、CDP、Badge、DevTools 请求记录
  content/      bridge.ts（isolated world）与 interceptor.ts（MAIN world）
  options/      设置页（场景 / 规则 / 自定义函数 / 映射 / 设置）
  popup/        工具栏 Popup
  devtools/     DevTools 页面与面板
  public/       manifest.json 与图标
tests/unit/     匹配、模板、日志等单元测试
e2e/            冒烟、CDP 用例与 fixture 服务
scripts/        构建、打包等脚本
```

## 构建说明

- `scripts/build.mjs`：先执行 Vite 构建 Vue 页面与 `src/public`，再用 esbuild 打包 `interceptor.ts`（IIFE）、`bridge.ts`（IIFE）、`background/index.ts`（ESM）。
- 新增扩展页面时，需要同时加入 `vite.config.ts` 的 `rollupOptions.input`，并在 `src/public/manifest.json` 中登记路径。
- `src/public` 是 Vite 的 `publicDir`，manifest 与图标会复制到 `dist/`。

## 测试说明

单元测试覆盖匹配引擎、生效域名选择、模板与表达式求值、自定义函数、日志预览等纯函数。

E2E 覆盖：

- fetch / XHR Mock、状态码与响应头
- 固定延迟、网络错误、阻断、未命中放行
- 域名映射转发到本地服务
- 全局暂停后完全放行
- 场景按页面域名自动匹配、无匹配或空域名不注入、修改域名后重新注册
- CDP 附加、图片请求 Mock、暂停后分离
- DevTools 请求记录写入

## 维护约定

- **不要修改持久化标识**：`chrome.storage.local` 的 `mockupState` 键、IndexedDB 数据库名 `mockup-request`、导出信封的 `app: 'mockup-request'` 都属于兼容性契约，改动会导致已有数据和导出文件失效。
- `debugger` 必须保持可选权限；Service Worker 中访问 `chrome.debugger` 前要判断 API 是否存在，避免未授权时监听注册失败。
- 页面注入模式下规则快照会下发到页面主世界；涉及敏感信息的规则应使用 CDP 模式。
- 内容脚本不写在 manifest 的 `content_scripts` 中，而是由 `src/background/contentScripts.ts` 按所有场景生效域名的并集动态注册。修改场景域名后必须保证注册范围同步更新；未匹配任何场景的页面不应注入任何脚本，域名并集为空时应注销全部内容脚本。空域名场景永不匹配任何页面。
- 页面生效场景由 `src/shared/domains.ts` 的 `profileIndexForHost` 决定（bridge 与 CDP 共用）；不要重新引入“按全局 activeProfileId 生效”的逻辑。`activeProfileId` 只表示当前编辑的场景。
- 规则唯一键为“目标域 + 相对路径 + 请求方法”，统一使用 `src/shared/matcher.ts` 的 `matchKey`。DevTools 新建规则前会按该键查找已有规则；保存时也会拒绝重复键。不要再按规则名称或 ID 判断重复。
- 新增和复制的规则按插入顺序追加到数组末尾（`push`）。列表展示与匹配查询统一倒序：后插入的规则优先，`matchRequest` 从数组末尾向前遍历。修改展示或匹配顺序时必须同时调整，保持“列表从上到下 = 匹配优先级”。
- 新增规则统一使用“目标域 + 相对路径”；匹配引擎仍兼容未设置 `target` 的历史完整 URL 规则。
- `forward` 动作不要求配置目标：未设置 `target` 时必须与“未命中规则的映射转发”完全一致（有映射按映射转发，无映射按原始 URL 转发），统一由 `resolveForwardTarget` 计算。`target` / `preservePath` 仅为兼容旧规则保留，编辑器中默认不展示。
- “重定向”动作已从编辑器移除；运行时代码仍保留 `redirect` 分支，以便历史规则继续执行。新规则只能选择 Mock / 转发 / 阻断，编辑旧的重定向规则时保存会被拒绝，直到改选其他动作。
- 转发必须保持请求体字节不变：页面注入模式在命中规则后通过 `Request` 序列化 init body，支持 FormData / Blob / ArrayBuffer 等二进制与多段请求，并保留自动生成的 `Content-Type`（含 multipart boundary）；CDP 模式优先使用 `postDataEntries` 的 base64 原始字节，`postData` 是普通字符串而不是 base64。不要把请求体退回“仅文本 / 1MB 截断”的实现。
- 转发只允许重写目标 URL、`Host`、`Content-Length` 等传输层信息；不要额外裁剪业务请求头。
- 拦截日志经 `interceptor → bridge → background` 汇总，正文预览上限为 16KB；新增处理分支时应调用统一的日志辅助函数。
- **模板求值不使用 `eval` / `new Function`**：MV3 扩展页面与 Service Worker 的 CSP 禁止动态代码执行，页面主世界也可能受站点 CSP 限制。表达式由 `src/shared/expression.ts` 的内置解释器执行，函数体为表达式或 `const`/`let`/`var`、`return`、`if/else`、语句块。
- `{{ }}` 占位符只允许函数调用与全局变量（含 `request.*`、`Math` 等内置全局对象）；参数只能是字面量、全局变量或嵌套函数调用。需要运算/对象/数组时放进自定义函数。保存规则时用 `validateTemplateExpressions` 校验，运行时用 `ExpressionRuntime.evaluatePlaceholder` 限制。
- 自定义函数随场景存储与导出；`RuleSnapshot.functions` 必须包含当前场景函数，页面注入与 CDP 两条链路都要传给 `TemplateContext.functions`。页面模式会把函数下发到主世界，涉及敏感逻辑时使用 CDP 模式。
- 新增或修改匹配语义时，同时更新 `tests/unit/matcher.spec.ts`、`tests/unit/domains.spec.ts` 和相关 E2E。修改模板/函数语义时更新 `tests/unit/expression.spec.ts`、`tests/unit/template.spec.ts`。

## 已知限制

- 不支持 SOCKS / 系统代理 / PAC。
- 不支持 WebSocket、EventSource Mock（原样放行）。
- 页面注入模式不覆盖静态资源、导航、Worker、Service Worker 请求；需要时使用 CDP 模式。
- 场景域名变化后，已经注入过脚本的页面会立即按新匹配关系卸载/恢复拦截；此前因域名不匹配而从未注入的页面需要刷新后才会开始拦截。
- 页面注入模式下，blob: / about:blank 等没有主机名的子框架不会匹配任何场景，因此不启用。
- CDP 模式当前覆盖标签页主目标与同进程 iframe；跨进程 OOPIF / Worker 的自动附加属于后续计划。
- 不提供完整的请求历史持久化、重放与 HAR 导出（后续计划）。
