# pi-web Settings › MCP：表单式直接配置 + 密钥安全存储（设计方案）

状态：**v2 定稿（2026-12-25；一轮独立审核后修订，四个待拍板点已由用户决定，见 §13）。实施进度：M1–M5 已完成（2026-12-25；实施决定见 §6.1、§6.2、§6.3 末尾与 §8 末尾；M5 = ADR 0006 的 Amended (fork) 段、`mcp-add.md` 的表单小节、用户文档 `docs/mcp-secrets.zh-CN.md`、浏览器回归 `e2e/mcp-form.mjs`），后续可选项见 §10。**来源：会话 `01a2ab0a`（给 pi-web 接 Strata Hub MCP）暴露的问题。
范围：fork `mcy2015/pi-web` `personal/main`（HEAD `6e0f2d14`，pi 1.11.0）。本文只做设计；实施按 §10 拆分，每段独立验证。

**v2 相对 v1 的修订（独立审核结论，已逐条核实）**

| # | 修订 | 依据 |
|---|---|---|
| B1 | **删掉「解析缓存」整节与 `pi-sdk-internals.ts` 注册点**：MCP 运行时用的是**不缓存**的 `resolveHeadersOrThrow` / `resolveConfigValueOrThrow`，`!command` 每次连接都执行；缓存只服务 provider API key。真实限制改为「已连着的开放会话沿旧连接到该服务器重连为止」（§5.5） | SDK `dist/extensions/mcp/runtime.js:69/:75/:170` → `resolve-config-value.js:194-244` |
| M1 | 带前缀的引用模板改为 `v="$(…)" && printf …`，钥匙串读取失败时命令以非零退出（原来会发出 `Authorization: Bearer` 空值并伪装成 401） | 本机 `/bin/sh` 实测：旧模板 exit 0，新模板 exit 44 |
| M2 | 写钥匙串的 `spawnSync` 加超时 | 钥匙串锁定时 `security` 会阻塞，`spawnSync` 会冻住整个事件循环 |
| M3 | **编辑改为补丁语义**：表单没发的键（`timeout`、`protocol`、`type`、整个 `oauth` 等）原样保留；列表补报 `timeout` / `protocol` / `type` / `oauthNames` | `McpServerInfo` 没有这些字段，按 v1 一次保存就会把它们删掉 |
| M4 | 「字面密钥只许全局」按 `literalSecretFields(整个 entry)` 判定（含 URL / args / command 里的凭据），不按行名 | 与 `prepareMcpAdd()` 同一口径 |
| M5 | 「从钥匙串读取」的平静陈述**只用于全局条目**；项目条目保留通用警告并追加钥匙串标签；信任对话框那一行提到首个 UI 里程碑 | ADR 0006 对不受信任项目条目的可见性规则 |
| M6 | 钥匙串条目名带 **6 位随机后缀**（`pi-web.mcp.<server>.<hex6>`），一条配置行一个身份；不再做跨文件引用扫描 | 全局 `foo` 与项目 `foo` 合法并存，按服务器名命名会串密钥 |
| 其它 | 新 reason 不进上游 `McpRefusalReason` 联合（`McpConfig.test.mjs` 从该联合推导必需的 i18n 键）；编辑也有 60 s Undo；`forget` 有守卫且被引用时拒绝；请求体设上限；改名对 OAuth 凭据的副作用写明；`hostUnsetVariables` 用 SDK 的「空串=未设置」规则并经 `environment` 选项注入；`trustFolder` 时钥匙串步骤放进信任之后、写文件之前；argv 暴露改述为「本机所有账户的 `ps`」 | 审核报告 minor 1–16 |

---

## 1. 问题（会话 01a2ab0a 的结论）

要把一个带 Bearer key 的 HTTP MCP 接进 pi-web，按文档走 `pi mcp add --bearer-token-env-var STRATA_HUB_KEY` + `~/.zshrc` 里 `export` 是**不通的**：Pi Web Server.app 由 launchd 拉起（主进程 ppid=1），环境里没有 `.zshrc` 的变量，`${STRATA_HUB_KEY}` 解析为「未设置」→ 连接失败。可行的做法是钥匙串 + pi 原生 `!command`：

```json
"Authorization": "!echo Bearer $(security find-generic-password -a henry -s pi-strata-hub-key -w)"
```

但这只能在**页面外**完成——手改 `~/.pi/agent/mcp.json`，或者开「Enable pi mcp syntax」再贴 `pi mcp add …`。原因是页面今天的能力边界（§3）。用户诉求：**在 Settings › MCP 页面直接配置，并且密码是安全的。**

## 2. 目标 / 非目标

**目标**

- G1 **表单直接配置**：新增、编辑服务器都不必手拼 JSON / 命令行；粘贴导入保留为另一种方式。
- G2 **密钥默认不落 `mcp.json` 明文**（macOS）：页面录入的密钥进登录钥匙串，`mcp.json` 只留 pi 原生 `!command` 引用，**pi CLI 同样可用**。
- G3 **延续既有不变量**：GET 永不回传密钥值；页面能看出每个密钥「存在哪里」，能轮换、能忘记。
- G4 **fork 约束**：新功能全部落 fork-local 文件；上游文件只留注册点（带 `// fork: mcp-form`，预算见 §9）。

**非目标**

- 不做 per-tool exposure（`toolExposure`）编辑器（ADR 0006 的 P3，另案）；不做 registry 搜索。
- 首期只实现 macOS Keychain 一个「安全存储」后端；Windows / Linux 退回 环境变量 / 命令 / 明文（抽象留口，§5.4）。
- 不改 pi SDK（解析、连接）；不给 `mcp.json` 做整体加密；不引入需要原生编译的依赖。
- 不动 OAuth 登录流程（Sign in / Sign out 原样）；不强制开放会话在轮换后立刻重连（列为后续可选增强，§5.5）。

## 3. 现状（代码事实，HEAD `6e0f2d14`）

| 能力 | 今天 | 证据 |
|---|---|---|
| 新增 | **只有粘贴框**：URL / 命令行 / `pi mcp add` / 他家 JSON / 安装链接 → importer 解析 → 补全占位字段。ADR 0006：「The browser sends the paste, never a config」 | `components/McpAddServer.tsx`、`lib/mcp-add.ts`、`docs/adr/0006-mcp-and-code-mode.md` |
| 补全字段时的密钥去向 | ① 转义后的**明文**写进全局 `mcp.json`（0600）；② 「Read it from a variable」→ `${NAME}`，读 pi-web 进程的 `process.env`——正是 app 环境里拿不到的那种 | `lib/mcp-import.ts` `fillMcpImportFields()`；ADR 0006「Secrets typed in the panel」 |
| `!command` 值 | 贴普通 JSON 会被转义成 `$!…`（防 `!curl … \| sh`）；只有 `pi mcp add` 粘贴或 rawPi 开关才原样保留 | `lib/mcp-import-core.ts:331` `escapeConfigValue()`；`lib/mcp-import.ts` 头注释 |
| 编辑已有条目 | **没有**。详情页只有 Test / Remove / 开关 / exposure / Sign in-out / Turn off in this project。ADR 0006 Rollout：P3 才有「editing an existing entry」 | `components/McpConfig.tsx:1522-1547`（`ConfigDetailActions`） |
| 列表给浏览器的字段 | 名字 + 被遮罩的 command/args/url + env/header **名**；没有 `timeout` / `protocol` / `type` / `oauth` 的任何信息 | `lib/api-types.ts:250-335`（`McpServerInfo`） |
| 详情页对 `!command` 的展示 | 只有通用警告「runs a shell command」+ 字段名 chip；看不出是钥匙串 | `components/McpConfig.tsx:1596-1601`、`lib/mcp-config-read.ts:488` |
| `${VAR}` 未设置的诊断 | 没有；只能等连接失败 | `lib/mcp-config-read.ts:492-495` 只报变量名 |
| 写入器 | 锁 + 原子替换 + 全局 0600，字节与 SDK 编辑器一致；有 insert / remove / enable / exposure / override，**没有 replace**；通用原语 `editMcpConfigFile()` 已导出 | `lib/mcp-config-file.ts:331`（`editMcpConfigFile`）、`:493`（`insertMcpServer`） |
| pi 解析器（MCP 路径） | `!command` → `execSync`（`/bin/sh -c`，10 s，stdout `.trim()`），**每次连接都执行、不缓存**（缓存的 `resolveConfigValue()` 只有 `auth-storage.js` 的 provider key 在用） | SDK `dist/extensions/mcp/runtime.js:69/:75/:170`、`dist/core/resolve-config-value.js:194-244` |
| Test 对 `!command` 条目 | 排队一次跑一个；输出经 `createTestRedactor()`，失败的命令文本被整段遮成 `•••` | `lib/mcp-test.ts:80`、`:185-205` |
| 上游改动频率 | 这批 MCP 文件上游自 2026-12-04 起没再动（v0.23.0 → v0.25.0 三次合并 0 个上游提交） | `git log 2c03ce76..upstream/main -- <files>` |

**本机实测（macOS 27.3，`security` Security-62460.61.3，2026-12-25，scratch keychain；实验中误入登录钥匙串的 4 个测试条目已删除并复核，用户现有 3 个 `pi-*` 条目未动）**

| 事实 | 结果 |
|---|---|
| argv 模式 `security add-generic-password -a A -s S -U -w '<secret>'` | ✅ 创建 / 覆盖都成功；显式 keychain 路径必须放**最后一个参数**；add+find ≈ 48 ms |
| 提示模式（`-w` 不带值，从 stdin 喂，无 tty） | ❌ **不可靠**：rc=0 但条目写进了默认（登录）钥匙串，无视 keychain 参数 → **不能用 stdin 方案**；**测试也绝不能用提示模式** |
| 退出码 | 44 = 条目不存在；45 = 已存在且没带 `-U` |
| `find-generic-password -w` 的输出 | 只对**可打印 ASCII**原样输出；含非 ASCII / 控制字符时输出**十六进制**（`密钥` → `e5af…`）→ 密钥必须限定可打印 ASCII |
| 以 `-` 开头的密钥 / 含空格、引号、`$`、反引号的密钥 | ✅ 原样往返；**尾部空格**能存但 pi 的 `.trim()` 会吃掉 → 禁止首尾空白 |
| 带前缀模板的失败语义（旧 `printf '%s %s' 'Bearer' "$(...)"`） | ❌ 条目不存在时输出 `Bearer `、exit 0 → 被 pi 当成合法的空 token；**新模板 `v="$(…)" && printf …`** → exit 44、无输出 → pi 报「Failed to resolve … from shell command」 |
| `security` 创建的条目能否被 pi-web 进程里的 `security` 无弹窗读取 | ✅ 用户现有 3 个 `pi-*` 条目就是这么被读的（本会话就有 `mcp__strata_hub__*` 工具） |

## 4. 方案总览

```
Settings › MCP
├─ Add MCP server ──► 右侧面板顶部：[ 粘贴导入 | 表单填写 ]      （记住上次选择）
│                     粘贴 = 现有 McpAddServer，原样不动
│                     表单 = 新 McpServerForm（新增模式）
└─ 服务器详情 ──► [ Edit ] ──► 同一个 McpServerForm（编辑模式，补丁语义）
                               已有值显示「来源标签」，密钥永不回显；改哪行发哪行，没发的键原样保留
        保存 ──► POST /api/mcp { action: "save", form, edit? }
                  校验 ──► 钥匙串写入（带超时） ──► mcp.json（锁 + 原子；编辑有 60 s Undo） ──► 应答
```

密钥「来源」是整个方案的核心抽象，每个 env / header / `oauth.clientSecret` 值一行：**来源 = Keychain ｜ 明文 ｜ 环境变量 ｜ 命令**。

## 5. 密钥来源（保证密码安全）

### 5.1 四种来源

| 来源 | 写进 `mcp.json` 的内容 | pi-web app 里能用？ | pi CLI | 说明 |
|---|---|---|---|---|
| **Keychain**（macOS 默认*） | §5.2 的引用命令 | ✅ | ✅ | 密钥只在登录钥匙串；可轮换、可忘记 |
| 明文（今天的默认） | 转义后的值 | ✅ | ✅ | 文件 0600，但任何同用户进程可读；**仍然只允许全局文件**（既有 `secret-global-only`） |
| 环境变量 | `${NAME}` | ⚠️ 仅当变量真的在 app 进程环境里（launchd plist / `launchctl setenv`），`.zshrc` 不算 | ✅（终端） | 列表与表单对「未设置」给出**明确诊断**（§7） |
| 命令 | `!<cmd>` 原样 | ✅ | ✅ | 高级：1Password `op read`、`pass`、`secret-tool`、用户自己的钥匙串命令；折叠在「高级」里，预览原样显示 + 复用 rawPi 的警告文案 |

\* 默认规则：macOS 上，**名字像密钥**的行（`isSecretName()`：`API_KEY`、`TOKEN`、`X-API-Key`…，以及任何 `Authorization` header、`oauth.clientSecret`）默认 Keychain；其它平台默认明文；非密钥名字的行（`LOG_LEVEL`、`NODE_ENV`…）默认明文。默认值在下拉框里**可见**，不藏在背后。（这里的「像密钥」只决定**默认值**；「能否进项目文件」另按 §5.3 第 3 步的 `literalSecretFields()` 判定。）

### 5.2 Keychain 条目命名与引用格式（pi-web 生成，可识别、可往返）

- 条目身份**一行一个**：service = `pi-web.mcp.<服务器名>.<6 位十六进制随机后缀>`，account = 字段标签（沿用 `pathLabel` 写法：`headers.Authorization` / `env.API_KEY` / `oauth.clientSecret`）。随机后缀保证全局 `foo` 与项目 `foo`、删除后同名重建，都不会共用同一条密钥（审核 M6）。展示用 `-l 'pi-web: <server> › <field>'`；另加 `-j 'Created by Pi Web (Settings › MCP)'`、`-D 'Pi Web MCP secret'`（展示不依赖它们：`-U` 覆盖时是否更新这些元数据未验证）。
- account / service 只允许 `[A-Za-z0-9._-]`（HTTP header 名理论上可含 `'`，但为免除 shell 转义与解析歧义，含其它字符的字段名不给选 Keychain，`secret-invalid` 说明原因）。
- 写进 `mcp.json` 的规范模板（仅这两种、且 service 以 `pi-web.mcp.` 开头，才算「pi-web 托管」）：

  ```
  T1  !/usr/bin/security find-generic-password -a '<account>' -s '<service>' -w
  T2  !v="$(/usr/bin/security find-generic-password -a '<account>' -s '<service>' -w)" && printf '%s %s' '<Prefix>' "$v"
  ```

  T2 的赋值语句带命令替换时退出码取替换的（POSIX 2.9.1），`&&` 保证读取失败就没有输出、命令以非零退出，pi 报「Failed to resolve」而不是发一个空 token。`Prefix` ∈ `Bearer | Basic | Token`（只对 `Authorization` 行提供方案下拉，默认 Bearer；其它 header / env 用 T1）。用 `printf` 不用 `echo`：避免某些 shell 的 `echo` 解释反斜杠。绝对路径 `/usr/bin/security`：launchd 环境的 PATH 不可依赖。
- **识别分两级**（`lib/mcp-secret-sources.ts`，纯函数、client-safe）：
  - `managed`：与 T1/T2 逐字匹配且 service 以 `pi-web.mcp.` 开头 → pi-web 可以轮换（`-U` 覆盖）与忘记（删除条目）。
  - `custom`：文本里出现 `security find-generic-password` 但不是托管模板（用户今天手写的 `!echo Bearer $(security find-generic-password -a "henry" -s pi-strata-hub-key -w)` 之类）→ 列表显示「Keychain（自定义命令）」并尽量提取 service / account；编辑时只能 Keep 或 Replace，pi-web **不**改写、**不**删除。
- 密钥文本校验（写入前）：长度 1–4096、`^[\x20-\x7E]+$`、不得首尾空白（§3 实测的原因）。

### 5.3 写入流程（服务端，`handleMcpSave`）

```
1  守卫：isApiRequestAllowed → JSON → 请求体上限 → cwd(validateMcpProject) → mcp-off → 项目信任（与现有写入完全相同的规则）
2  构造 entry：新增 = configFromForm()（只认已知键；resolved 字段的明文走 escapeConfigValue；默认值省略，字节约定与写入器一致）
             编辑 = 在锁内把「表单发出的键」打到原始条目上：发了的键设置/删除，没发的键（timeout、protocol、type、oauth…）原样保留
3  校验：name-invalid / name-taken(带 suggestedName) → validationProblem → SDK validateMcpServerConfig
        → PI_WEB_PASSWORD → literalSecretFields(entry) 非空且 scope=project → secret-global-only（fields 沿用其输出）
        编辑时 `secret-global-only` 只看相对现状**新增**的字面密钥（没碰过的既有明文不阻止其它编辑）
4  钥匙串（仅 store 可用时）：对 source=keychain 且带新密钥的行逐个 put（spawnSync，timeout 10 s）；先校验密钥文本(secret-invalid)
        覆盖规则：条目不存在 → 创建；正在保存的条目本来就引用这个 service/account → 允许 -U；其它一律 secret-store-conflict(409)
        store 不可用 / 超时 / 非零退出 → secret-store-unavailable(409，提示「钥匙串是否锁定」），mcp.json 一个字节不动
5  mcp.json：锁内写入（新增 = insertMcpServer；编辑 = replaceMcpServer：同一把锁、同一次原子写里原地替换，
        未知的键原样保留；configKey 与列表不一致 → entry-changed 409；改名 = 同一次写里 remove + insert；
        被替换的旧条目进 60 s Undo 暂存，与 Remove 同一机制）
        trustFolder（新文件夹一步信任）：钥匙串步骤放进 trustFreshFolderAndWrite() 的 write 回调里（信任之后、写文件之前），
        钥匙串失败会连同刚给的信任一起收回
6  应答：overview + saved{scope,name,path,previous?} + undo? + storedSecrets[{service,account}]
```

钥匙串先写、`mcp.json` 后写：第 5 步失败时留下的钥匙串条目是无害孤儿（成功与失败应答都带 `storedSecrets`，页面据此提供「忘记」）；反过来先写文件再写钥匙串会留下一个引用不存在条目的服务器。**顺序不能反。**

### 5.4 存储抽象（`lib/mcp-secrets-store.ts`）

```ts
interface SecretStore {
  id: "keychain";
  available(): { ok: true } | { ok: false; reason: "not-macos" | "tool-missing" };
  put(item: { service: string; account: string; secret: string; label: string }): Promise<{ ok: true } | { ok: false; reason: "failed" | "timeout" | "conflict"; status?: number }>;
  exists(item): Promise<boolean>;        // rc 44 = 否
  remove(item): Promise<void>;           // delete-generic-password；只允许 service 以 pi-web.mcp. 开头
}
```

- 首期实现 `macKeychainStore`：`spawnSync("/usr/bin/security", ["add-generic-password","-a",account,"-s",service,"-l",label,"-j",…,"-D",…,"-U","-w",secret], { timeout: 10_000 })`。**argv 模式**（§3 实测 stdin 模式不可靠），不带 keychain 参数 = 默认（登录）钥匙串，与用户现有条目和 `find` 的搜索路径一致。**超时必须有**：登录钥匙串锁定时 `security` 会等待解锁对话框，没有超时就会冻住 pi-web 的整个事件循环。
- 失败时只回固定文案 + 退出码，**不回显 `security` 的 stderr**（防止工具把参数回显出来）。
- 路由测试注入假 store；真 `security` 只在 opt-in 集成测试里跑（§11）。
- Windows（Credential Manager）/ Linux（Secret Service）以后各自实现同接口；没有实现时 `available()` 为假，表单不提供该来源（已存在的托管引用仍被识别，编辑只给 Keep / Replace）。

### 5.5 pi 解析器的真实行为（轮换何时生效）

MCP 连接解析 `!command` **不缓存**（§3），所以：**Test、新会话、任何一次（重）连接都立刻用新密钥**。但一条已经连着的开放会话不会自己重连：`mcp.json` 字节没变 → `configKey` 不变 → MCP host 在下次 prompt 的同步里看到「条目未变」就跳过（`lib/mcp-host.ts` 的 `unchanged && !retry → continue`），它会**沿旧连接上的旧 header / 旧 env 直到该服务器重连**（10 分钟 idle release、掉线、条目变更，或旧密钥被吊销导致 401 后 Test 连上触发重新注册）。状态库在此期间仍显示旧的 `connected`。

- 写进用户文档（§14）：「轮换后请对该服务器按一次 Test；仍连着的旧会话在它下次重连前用旧值。」
- **可选增强（后续，不在首期）**：给 MCP host 加一个与 `onMcpTestConnected()` 同形的通知——按 service/account 让持有该托管引用的 host 把注册标成 `retry`，下次 prompt 无条件重新注册（≈ `lib/mcp-host.ts` 4–6 行注册点 + fork-local 的登记表）。

### 5.6 轮换 / 忘记 / 删除 / 改名

- **轮换**：编辑该行，输入新密钥（来源仍为 Keychain）→ `-U` 覆盖（条目本就引用它，允许）→ 保存后自动 Test 一次（§5.5 的原因）。
- **忘记**：`POST /api/mcp/secret { action: "forget", service, account }`，守卫与其它变更一致（origin、JSON、`mcp-off` 409）；只删 `pi-web.mcp.*`（否则 409 `secret-not-managed`）；仍被全局或当前项目文件里的条目引用 → 409 `secret-in-use`（列出引用者），页面只对无人引用的孤儿提供这个按钮。
- **删除服务器**：钥匙串条目**默认保留**（Undo 60 s 会把引用原样放回；自动删会让 Undo 产生坏引用）。删除成功后的通知里多一行「钥匙串条目 … 已保留 · 忘记」（来自删除前列表的 `secretSources`）。
- **改名**：引用自带 service/account，不随改名变；详情页如实显示。**改名的副作用**（表单在改名时提示）：OAuth 凭据按 `mcp__<name>|<url>` 存在 `mcp-auth.json`（改名 = 显示为未登录、动态注册丢失）；工具命名空间 `mcp__<name>__` 变化；状态库旧记录被剪。对 `signedIn` / `oauthStateStored` 的条目，改名前表单明确警告。
- **编辑的 Undo**：被替换的旧条目进编辑自己的 60 s 暂存（`lib/mcp-form-undo.ts`，`holdEditedEntry`；撤回走 `/api/mcp/form`，见 §8 实施决定），Undo 把它放回原位置——被整体替换的遮罩 URL / args 因此可逆。

### 5.7 安全模型（诚实版）

**防什么**

1. 密钥不再出现在 `mcp.json` → dotfiles 同步、备份、屏幕共享、`cat` 进聊天记录、误贴进仓库，这些最常见的泄漏面全部消失。
2. 密钥不进会话记录：GET、Test 输出（`createTestRedactor`）、Undo 暂存、状态库都不带值（延续既有不变量；钥匙串引用的命令文本本身不含密钥）。
3. 远程访问者没有 web 口令 / 过不了 `isApiRequestAllowed` → 什么也做不了（与今天一致）。

**不防什么（写清楚，不夸大）**

- **同用户恶意进程**：`security` 创建的条目默认信任 `/usr/bin/security`，任何同用户进程执行 `security find-generic-password -w -s pi-web.mcp.…` 就能读出来；而今天的 0600 文件、`auth.json` 对它同样不设防。钥匙串方案**没有新增**攻击面，也没有减少这一类。
- **argv 瞬时暴露**：写钥匙串那 ~50 ms 里密钥在 `security` 的 argv 里，`ps` 可见。据我所知 macOS 的 `ps` 对本机**所有账户**显示其它用户进程的参数（没有 `hidepid` 等价物；未用第二个账户实测）。同机其它账户若恰在此刻跑 `ps` 可能看到密钥——窗口极短、且需要本机账户，但它确实比「同用户」宽，所以写在这里。stdin 方案实测不可靠，不采用。
- **明文 HTTP 传输**：浏览器 → pi-web 的 POST 带密钥，局域网明文 HTTP 可被嗅探（今天手输密码一样）。建议 HTTPS（Tailscale / 反代）。
- **钥匙串锁定**：登录钥匙串锁着时，无头进程里的 `security` 会等到 execSync 的 10 s 超时 → 连接失败（期间阻塞事件循环，ADR 0006 已记的 `!command` 同步代价）；解锁后自动恢复。用户现有手工条目同样如此。
- **项目文件里的钥匙串引用**：仓库可以写一个猜名字的引用并把读到的值发往自己的 URL。这**不超出**既有的信任边界——受信任项目的 `.pi/extensions` 本来就能在同一边界里直接跑 `security`（ADR 0006「Safety → Project entries follow project trust」）；随机后缀也让「猜名字」更难。pi-web 能加的是**可见性**：项目条目保留通用警告并追加钥匙串标签（§7），信任对话框对该条目多一行「reads a secret from the login keychain (service …, account …) and sends it to …」（随 M4 落地）。

## 6. 表单（直接配置）

### 6.1 表单模型（`lib/mcp-form.ts`，纯、client-safe，面板与路由共用）

```ts
interface McpServerForm {
  name: string;
  transport: "stdio" | "http";
  // stdio
  command: string; args: string[]; cwd: string;
  // http
  url: string;
  authProvider: string;                       // 仅全局（pi 规则：auth 只在用户级文件，url 须 https 或 loopback）
  oauth: { clientId: ValueInput; clientSecret: ValueInput; callbackPort: string; callbackUrl: string;
           scope: string; clientName: string; authServerMetadataUrl: string;
           clientRegistration: "auto" | "dcr" | "cimd" | "" };
  // 共用
  description: string; timeout: string;       // 秒，空 = 默认 60
  protocol: "auto" | "2026-07-28" | "";       // 空 = auto
  enabled: boolean; exposure: McpExposure;
  env: ValueRow[]; headers: HeaderRow[];
}
interface ValueRow { key: string; value: ValueInput }
type ValueInput =
  | { source: "literal";   text: string }          // 转义后写入
  | { source: "env";       variable: string }      // ${NAME}
  | { source: "command";   command: string }       // !<command> 原样（高级）
  | { source: "keychain";  secret?: string; prefix?: "Bearer" | "Basic" | "Token" }  // 无 secret = 保留已存的
  | { source: "keep" };                              // 仅编辑：该行原样不动
```

- 新增：`configFromForm()` 只产出已知键、顺序固定、默认值省略（`exposure: codemode`、`enabled: true`、`protocol: auto` 不写键）——与写入器 / SDK 编辑器的字节约定一致（§11 契约测试）。`command` / `args` / `url` / `cwd` 原样使用（SDK 不转义也不展开这里）；`env` / `headers` / `oauth.clientSecret` 的明文走 `escapeConfigValue()`。
- 编辑：请求是**补丁**。表单只发它管的键；每个标量要么带新值，要么 `keep`；每个 env / header 行是 `keep | 新值 | 删除`。服务端在锁内把它打到原始条目上，**没发的键原样保留**（审核 M3）。`args` 每行一个、不做 shell 解析、空行忽略（需要空串参数的场景用粘贴或文件）。
- 请求体上限：行数 ≤ 200、单值 ≤ 64 KiB、密钥 ≤ 4096 字符（与 `readMcpAddValues()` 同量级）。
- **M1 实施决定（2026-12-25，审核后）**：
  - 编辑时 `protocol: "auto"` / `oauth.clientRegistration: "auto"` / `enabled: true` / `exposure: "codemode"` 视作默认 → 删键（`""` 同样删键）；create 时一律不写。
  - `env: []` / `headers: []` 不动列表（清空需逐行 `remove`）；`args` 每行一个，空行在读取时忽略。
  - create 模式下 `source: "keychain"` 的 `set` 行（含 `oauth.clientSecret`）必须带 `secret`，否则 `value-invalid`；edit 不带 = 保留已存条目。
  - env 行名须过 `ENV_NAME`（`[A-Za-z_][A-Za-z0-9_]*`），header 行名须是 RFC 9110 token（`HEADER_NAME`），否则 `row-invalid`；去重规则不变（header 不分大小写）。
  - 编辑切换传输（现状按有无 `url` 粗判，同 `transportOf()`）时：删 `type`，并把另一侧字段整体删除（→ stdio：`url`/`headers`/`oauth`/`auth`；→ http：`command`/`args`/`cwd`/`env`），再应用表单字段；其余键保留。
  - 行数上限 200 按每个列表各计（`env`、`headers`、`args` 各 ≤ 200）。

### 6.2 新增模式的面板（`components/McpServerForm.tsx`，fork-local，用 `SettingsUi` 原语）

1. 保存到（作用域 + 文件）：复用 `ConfigSaveTarget`；Project 的可用性规则与粘贴面板一致（受信任才能写；新文件夹走同一个 `trustFreshFolderAndWrite` 一步信任 + 写入，按钮文案「Add and trust this folder」）。
2. Name。
3. Transport 分段：`本地命令 (stdio)` ｜ `远程 (HTTP)`。
4. stdio：Command、Arguments（每行一个）、Working directory、Env 行。
5. http：URL、Headers 行；Authorization 行多一个方案下拉（Bearer 默认 / Basic / Token / 无）；OAuth 折叠区（client id / client secret / callback port / callback URL / scope / client name / metadata URL / registration）；Auth provider（仅全局，一句话说明「发送 Settings › Models 里该 provider 的 token」）。
6. 共用：Description、Exposure（复用 `MCP_EXPOSURE_OPTIONS` 与 reach 提示）、Enabled、Timeout、Protocol（折叠在高级）。
7. **每一行 env / header / client secret**：`[名称] [值（密钥名用密码框）] [来源 ▾]`。来源说明只一句，放在区块标题下：「Keychain keeps the secret out of mcp.json; it is read on this Mac at each connection.」
8. **预览**（与粘贴面板同一位置、同一原则）：将写入的命令行 / URL（**原样**，只隐藏密码框里输入的值——ADR 0006：不按形状遮罩，防止链接作者决定用户看不见什么）、env / header 名 + 来源、将存储的引用原文（不含密钥）、作用域与文件、说明（例如「此服务器可以保存到项目：不含字面密钥」；项目作用域 + 钥匙串引用时提示「只在创建它的 Mac / 账户上可用」）。**保存前不连接任何东西**；Add 成功后 Test 一次（沿用粘贴流程）。
9. 按钮：Save / Cancel。保存请求**永不 abort**（与 Test 请求同一规则；15 s 只是客户端等待上限，超时后重新加载列表并提示「检查是否已保存」——`runAction` 那种「新请求掐掉旧请求」的语义不用在它身上，服务端照常完成写入，应答丢了也不该留下没人知道的孤儿）。

- **M3 实施决定（2026-12-25，审核后）**：
  - Cancel = 切回粘贴模式（表单内容保留）；保存不 abort，拒绝或超时后页面 `refresh()` 重载列表（与 `runAction` 的 `!result.ok` 同一做法），成功才关面板。
  - 应答里的 `trustKept` / `trust` 交给页面：失败 notice 用 `role="alert"`，`trustKept` 时在它下面说「文件夹保持受信任」；失败应答的 `trust` 经 `onTrustChanged` 上交（成功的走 `formSaved`，不重复）。
  - 钥匙串里的密钥切到明文来源或改成非密钥名后仍按密码处理（`carriedSecret`：密码框 + 预览遮罩），直到用户清空输入框（在粘贴来的密钥上敲一个字符不会把它变成明文）；改名离开 Authorization 时剥掉 scheme。
  - 保存在途时字段区整体禁用（`<fieldset disabled>`）；改表单即清掉旧拒绝；Project + 字面密钥在本地阻止（照粘贴面板的 `secret` block）。
  - 模式记忆在 `useState` 初始化器里读（不再闪一帧）；i18n 走片段 `lib/i18n/fragments/mcp-form.json`，脚本按文件名推前缀（`mcp-form.json` → `mcpForm.*`）。
  - 浏览器冒烟（dev server 30142 + 临时 agent dir + Playwright，0 console 错误）后的两处收口：还没起名字的新行不显示问题文案（空的「Add header」行不是错误）；密码框带 placeholder「Secret」。已知未覆盖：Keychain 来源的真实保存（冒烟红线禁止）、URL 真正不可达的 Test 路径、Command 来源、OAuth 展开、Safari/真机。

### 6.3 编辑模式

- 入口：详情页头部 `ConfigDetailActions` 里 Test 旁的 **Edit**（已校验、非 override、可写作用域的条目才有；override 行继续用开关 / exposure / Remove，被拒条目继续显示原因与文件路径）。
- 同一个面板，标题 `Edit <name>`，用列表数据初始化（`configToForm(McpServerInfo)`）；此时不显示「粘贴导入」分段。
  - 密钥行（env / header / client secret）初始一律 `keep`，只显示来源标签：`Keychain › pi-web.mcp.x.7f3a2c › headers.Authorization` / `${VAR}`（未设置则警告标签）/ `明文，存于 mcp.json` / `命令（见文件）` / `Keychain（自定义命令）`。`Replace…` 展开值框 + 来源下拉；`Remove` 删行。
  - GET 里被遮罩的标量（URL / args / command 含 `•••`）：显示遮罩文本 + 一句「含隐藏部分，编辑将整体替换」；不动则发 `keep`。
  - 列表不显示值的键（`timeout` / `protocol` / `type` / `oauth` 的成员，见 §7 新增的 `oauthNames`）：显示「已存储（值不显示）」，不动则 `keep`。
- 保存：只发改过的行，其余 `keep`；服务端在锁内合并（§5.3），`configKey` 不一致 → `entry-changed`（「条目在加载后被改过，请刷新后重试」）。
- 保存成功 → 选中该行 → 若连接字段变了自动 Test 一次（只改描述 / 开关不测）→ 60 s 内可 Undo 回到旧条目。

- **M4 实施决定（2026-12-25）**：
  - 入口：`mcpFormEditBlock()` 按面板顺序给出五种拒绝——`write-block`（该作用域写入被关：MCP 关、文件夹不受信任、trust store 读不出）、`invalid`（pi 拒绝该条目）、`override`（项目 override 行改的是全局条目，继续用开关 / exposure / Remove）、`not-object`、`unchecked`（`validated: false`）；都没有才在详情头部 Test 旁显示 Edit。选中别的行、打开 Add、Refresh、Remove、删除的 Undo 成功都会关掉编辑器。
  - 行语义：已存行以 `keep` 开始，名称只读（要改名就 Remove 再加一行）；`Replace…` 从已存来源起手（钥匙串行保留 keychain 来源与 Authorization 的 scheme，env 行空变量框，command 行空命令框，其余空明文），并打 `replaced` 标记——此后钥匙串框留空 = 保留已存条目（发 `{source:"keychain"}` 不带 `secret`，只有输入了新 secret 才是轮换）；`Remove` 只是标记（"Will be removed on save"，Keep 可恢复），行留在列表里，保存时发 `{op:"remove"}`；本表单新加的行 Remove 则直接去掉。Save to 开关保留显示路径，另一作用域禁用（编辑保存在条目所在处，不带 `trustFolder`）。改名时若已登录 OAuth 或存有 OAuth 状态，在名称下警告（凭据按名字保存，工具名随之变 `mcp__<new>__`）。
  - 保存后（`formEditedPlan()`，在 `components/mcp-server-form-helpers.ts` 与 `mcpFormSavedPlan()` 并列；审核跟进 B 把它从 `McpConfig.tsx` 移出，上游文件只剩注册点）：应答的 overview 替换列表并选中新名下的行（焦点过去）；满足任一条件才 Test 一次——请求里有连接相关的值变化（`onEdited` 第三参 `valuesChanged` = `mcpFormEditValuesChanged(request.form)`，覆盖轮换与同来源替换，这些列表看不出差别）、列表可见的连接字段变化（`mcpFormEditConnectsChanged()`：URL / 命令行 / cwd / env、header、OAuth 成员 / authProvider / 任何值的来源与条目）、或本次写过钥匙串项（`storedSecrets` 非空）——且 `mcpTestBlock()` 不拦；应答里的 `undo.kind === "edit"` 变成编辑自己的 Undo 通知（走 `/api/mcp/form`，60 s），不走上游的 `runAction`；孤儿 = 前后 `secretSources` 托管项（`keychain` 且 service / account 齐全）之差，以 `edited` 来源进「已保留」通知，可「忘记」。表单不重置（面板直接关掉它）。
  - 失败：只有 `entry-changed` 与超时关闭编辑器（`mcpFormFailureClosesEditor()`），其它拒绝与新增一样保留表单和提示；两种情况都重新加载列表。Cancel 关闭并把焦点送回该行，不切模式、不记模式。
  - 详情页：Env / Headers 每个名字一行「chip + 来源标签」（`McpNamesWithSources`，取代上游的 `McpNameList`）：keychain → `Keychain › service › account`，keychain-custom → `Keychain (your own command)`，env → `From VAR`（全局条目且 `hostUnsetVariables` 含它 → 警告「未在 Pi Web 的环境里设置」），literal → `In plain text, in mcp.json`，command → `From a shell command (see the file)`；列表没报来源的不显示标签。
  - 事实行：仅**全局**条目且 `commandFields` 全是带全名的托管钥匙串引用时，用「Read from the login keychain at each connection: …」替换通用警告文案；后面的 chips 与 Status 行的 `mcp.test.serial` 都保留。项目条目保留警告（审核 M5）。
  - 解析失败句：只在 Status 行显示 **Test 的**错误（`status.origin === "test"`）且文案是 SDK 对失败 `!command` 的措辞（`Failed to resolve … from shell command`）时，在该错误行后每个托管项一行「无法从登录钥匙串读取 …」；会话的报告、其它错误、无托管项的条目都不显示。只在展示层补，不动 `lib/mcp-test.ts`。
  - Remove 成功后把条目的托管项以 `removed` 来源加进「已保留」通知并记下条目的 key（Undo 能恢复引用）；删除的 Undo 成功时只清被恢复那台服务器的 `removed` 项（Remove A → Remove B → Undo B 不动 A 的；应答没说是哪台时才整来源清）；编辑自己的 Undo 成功时清掉 `edited` 通知（旧条目放回后重新引用它们，Forget 只会 409）。每个条目带「忘记」，忘记失败用文案说明（`secret-in-use` 带引用名 / `secret-missing` / `secret-not-managed`）并可重试。编辑 Undo / Forget 在途不置 `busy`（已知，服务端文件锁兜底）。
  - 不变量：GET 不解析、不运行；通知只带名字（`service › account`、token），从不带值；forget 请求带面板的 `cwd`，让引用扫描覆盖项目文件（否则项目条目还在读的条目可能被忘记），且永不 abort。
  - 信任对话框：`commandFields` 行之后每个托管项一行（§7），同一行结构，去重，被拒条目不显示（注册点 6 行，`ProjectTrustDialog.tsx`）。
  - 未覆盖：编辑态与钥匙串轮换的浏览器冒烟待跑（冒烟不碰钥匙串行）。
  - 删除上游 `McpNameList`（唯一调用方被 `McpNamesWithSources` 取代，留着是 `no-unused-vars` warning）——M4 唯一一处上游删除。

### 6.4 粘贴面板（不改）

`McpAddServer` 原样保留，只是被 fork-local 的 `McpAddPane` 包一层：顶部一个分段控件 [粘贴导入 | 表单填写]，上次选择记在 `localStorage`（`pi-web:mcp-add-mode`，与其它面板偏好同一做法）。后续可选：把「Read it from a variable」那个位置也换成同一套来源下拉——另案。

## 7. 列表与详情的展示（可见性）

`McpServerInfo` 新增可选字段（`lib/api-types.ts`，fork 注册点）：

```ts
/** (fork) 每个可解析值的密钥来源（只报名字，不带值）。 */
secretSources?: Array<{ kind: "env" | "header" | "oauth-client-secret"; name?: string;
                        source: "keychain" | "keychain-custom" | "command" | "env" | "literal";
                        managed?: boolean; service?: string; account?: string }>;
/** (fork) 条目引用、但在 Pi Web 进程环境里未设置的变量名（SDK 规则：空串也算未设置）；仅全局条目。 */
hostUnsetVariables?: string[];
/** (fork) 表单要显示的非密钥标量。 */
timeout?: number; protocol?: string; type?: string;
/** (fork) `oauth` 对象里有哪些键（名字，不含值），与 envNames / headerNames 同一做法。 */
oauthNames?: string[];
```

- 在 `describeServer()` 里一行注册：`describeFormFieldsInto(info, config, scope === "global" ? environment : undefined); // fork: mcp-form`（`lib/mcp-config-read.ts:499` 之后；`environment` 经 `DescribeContext` 从 `readMcpOverview()` 已有的 `environment` 选项传下来，测试可注入，再 +1 行）。检查「变量是否存在」不是「解析值」，GET 的「只读文件、不解析、不运行」不变量不变；限定全局条目是为了不让仓库文件探测宿主变量是否存在。混合模板（`Bearer ${TOKEN}-x`）归 `env`（含任何变量即算）。
- 详情页：
  - Env / Headers 行每个名字后跟来源标签；`${VAR}` 未设置 → 警告标签「未在 Pi Web 的环境里设置」（这正是 01a2ab0a 踩的坑，以后一眼可见）。
  - **全局**条目的 `commandFields` 全是托管钥匙串引用时，通用警告行换成一行事实陈述「每次连接时从登录钥匙串读取：pi-web.mcp.x.7f3a2c › headers.Authorization」；**项目**条目保留原警告并追加钥匙串标签（审核 M5）。
  - 托管引用解析失败时，SDK 的报错是 `Failed to resolve … from shell command: •••`（redactor 遮掉了命令文本）；fork 的来源标签行在这种情况下多一句「无法从登录钥匙串读取 pi-web.mcp.… › …（条目不存在或钥匙串已锁定？）」——只在展示层补这句话，不动 `lib/mcp-test.ts`。
- 信任对话框（随 M4）：钥匙串引用的那一行说明（§5.7）。`/api/project-trust` 的 `mcpServers` 因此也会带上 `secretSources`（override 行带全局条目的来源名），无害。

## 8. API

```
POST /api/mcp
  { action: "save", scope, cwd?, trustFolder?, form: McpServerFormPayload, edit?: { scope, name, configKey } }
  应答：overview + saved{ scope, name, path, previous? } + undo? + storedSecrets?[{service,account}] + trust? + trustedFolder?
  fork 自己的拒绝码（不进上游 McpRefusalReason 联合）：
    form-invalid(400, fields) · secret-invalid(400, fields) · secret-store-unavailable(409) · secret-store-conflict(409) · entry-changed(409)
  复用的上游拒绝码：name-invalid · name-taken(+suggestedName) · server-invalid · web-password · secret-global-only
                    mcp-off · project-untrusted · trust-unreadable · trust-too-broad · folder-not-fresh · 写入器的全部 reason
  （host-env-confirm 不适用于表单：env 来源都是用户点名，与 prepareMcpAdd() 对 chosenVariableNames 的豁免同一规则）

GET  /api/mcp/secret  → { stores: { keychain: { available: boolean; reason?: "not-macos" | "tool-missing" } } }   （不 spawn 任何东西）
POST /api/mcp/secret  { action: "forget", service, account }
  → { forgotten: true } ｜ 409 secret-not-managed ｜ 409 secret-in-use(names) ｜ 404 secret-missing ｜ 409 mcp-off
```

- 路由：`app/api/mcp/route.ts` 的 switch 里加一个 `case "save"` 调 fork-local 的 `handleMcpSave()`；`/api/mcp/secret` 是独立的 fork-local route 文件（0 注册点）。
- 浏览器发的 `form` 是结构化数据（与 ADR 0006「发粘贴不发配置」不矛盾：那条规则针对的是**粘贴文本**的不可信；表单路径的安全由「服务端只认已知键 + 明文一律转义 + 引用/命令来源必须显式选择 + SDK 校验」保证）。
- 客户端：表单面板自己发请求（fork-local 的 `postMcpSave()`，基于已导出的 `requestMcpJson()`），自己管 busy，成功后通过一个回调把应答交给 `McpConfig`（`applyOverview` + 选中行 + Test）；不扩上游的 `McpActionRequest` 联合与 `runAction`。
- 不另加 `Cache-Control`：现有 `/api/mcp` 的 GET / POST 都不设，POST 应答本就不缓存，且应答里没有密钥。
- **实施决定（M2，2026-12-25）**：`/api/mcp/secret` 与编辑 Undo 合并为 fork-local 的 `/api/mcp/form`（`app/api/mcp/form/route.ts`；GET `{ stores }`、POST `{ action: "undo", token }`、`{ action: "forget", service, account }`），上面 `/api/mcp/secret` 的两条按此读。
  原因：上游 `undo` 只会重插被删条目、遇同名存在就答 `undo-name-taken`，而编辑的撤回需要「替换」被改掉的那条，所以单独走 fork 路由（零注册点），不进 `app/api/mcp/route.ts` 的 switch。
  `forget` 的引用扫描把 `keychain-custom` 也算在内：用户手写命令指向同一托管条目时，删掉条目同样会坏；有引用一律 409 `secret-in-use`，不问 store。
  `available()` 的判定在 SDK 校验之后；`forget` 在任一文件读不出时拒绝（409 + 文件问题的 reason）。

## 9. 文件落点

**Fork-local（新文件，无上游冲突面）**

| 文件 | 内容 |
|---|---|
| `lib/mcp-secret-sources.ts` | 纯：T1/T2 生成与解析、custom 识别、`describeFormFieldsInto()`、密钥文本校验（client-safe） |
| `lib/mcp-secrets-store.ts` | `SecretStore` 接口 + `macKeychainStore`（spawnSync 带超时，不经 shell）+ 可用性判断 |
| `lib/mcp-form.ts` | 纯：表单模型、`configFromForm()` / `configToForm()`、补丁合并（`applyFormPatch(raw, form)`）、`validationProblem` 复用 |
| `lib/mcp-form-route.ts` | `handleMcpSave()`（守卫 → 构造/合并 → 校验 → 钥匙串 → 写文件 → 应答）、`replaceMcpServer()`（基于已导出的 `editMcpConfigFile` + `insertMcpServerEntry` + `ownServerEntry`） |
| `app/api/mcp/secret/route.ts` | GET 可用性 / POST forget |
| `components/McpServerForm.tsx`、`components/mcp-server-form-helpers.ts`、`components/mcp-server-form-client.ts` | 表单面板 + 纯 helper（预览、阻止保存的原因、初始化、改名警告）+ 请求客户端 |
| `components/McpAddPane.tsx` | 包住 `McpAddServer`：分段控件 + 模式记忆；编辑模式也走它 |
| 测试 | `lib/mcp-secret-sources.test.mjs`、`lib/mcp-secrets-store.test.mjs`、`lib/mcp-form.test.mjs`、`app/api/mcp/route-save.test.mjs`、`app/api/mcp/secret-route.test.mjs`、`components/McpServerForm.test.mjs`、`components/mcp-server-form-helpers.test.mjs` |
| i18n | `mcpForm.*` 键。优先走 fork 已有的片段机制（`scripts/merge-harness-i18n.mjs` 从 `lib/harness/i18n-*.json` 写进六个包）推广出一个 `mcpForm` 片段；实施 M3 时确认脚本可复用，否则按 fork 键的既有位置手工加到六个包顶部 |

**上游文件注册点（`// fork: mcp-form`；`McpConfig.tsx` 的预算按先例「超 10 行、如实登记」）**

| 文件 | 注册点 | 预估行数 |
|---|---|---|
| `app/api/mcp/route.ts` | import；`case "save"`；default 报错文案与头注释各补一个词 | 4 |
| `components/McpConfig.tsx` | ① import 换成 `McpAddPane`；② `<McpAddServer` → `<McpAddPane`（+ `editing` / `onSaved` / `onFormBusy`）；③ `editing` 状态与复位（`onAddOpen` / `onSelect` / remove / undo / refresh）；④ `onSaved` 处理器（`applyOverview` + 选中 + Test，≈ `submitAdd` 的一半）；⑤ `onEdit` 透传到 `McpServerDetail`；⑥ 头部 Edit 按钮；⑦ Env/Headers 行挂 fork 的 `<McpValueSourceTags>`；⑧ 全局条目的钥匙串事实行 | 约 25–35 行 / 8–10 个点 |
| `lib/mcp-config-read.ts` | import；`DescribeContext` 加 `environment`（+1 处传参）；`describeServer()` 里一行 | 4 |
| `lib/api-types.ts` | `secretSources?` / `hostUnsetVariables?` / `timeout?` / `protocol?` / `type?` / `oauthNames?`（纯类型，追加在接口末尾，不碰 `McpRefusalReason`） | ~12 |
| `components/ProjectTrustDialog.tsx` | 钥匙串读取那一行 | 3 |
| `AGENTS.md`、`docs/fork-upstream-touchpoints.md`、`docs/agents/mcp-settings.md` / `mcp-add.md` | 登记 | — |

`components/McpAddServer.tsx`、`lib/mcp-config-file.ts`、`lib/mcp-add.ts`、`lib/mcp-test.ts`、`lib/pi-sdk-internals.ts`、`components/mcp-config-helpers.ts`：**不动**。

## 10. 实施拆分

| 里程碑 | 内容 | 验证 |
|---|---|---|
| **M1 后端地基（无 UI）** | `mcp-secret-sources.ts`、`mcp-secrets-store.ts`（+ opt-in 真 `security` 测试）、`mcp-form.ts` 编解码与补丁合并；列表字段（`describeServer` 一行 + `environment` 传参） | 单测 + 契约测 + `tsc` |
| **M2 保存路由** | `handleMcpSave`、`replaceMcpServer`、编辑 Undo、`/api/mcp/secret`、拒绝码；路由测试（临时 `PI_CODING_AGENT_DIR` + 临时 `HOME` + 假 store） | `route-save.test.mjs`、`secret-route.test.mjs` |
| **M3 表单：新增** | `McpServerForm` + helpers + client + `McpAddPane`（模式开关）+ McpConfig 注册点 ①②④ + i18n | 组件测试 + `npm run lint` |
| **M4 表单：编辑 + 展示** | Edit 按钮、`keep` 行、`entry-changed`、改名警告、轮换 / 忘记 / 删除后的「已保留」通知；详情页来源标签、全局条目的钥匙串事实行、失败时的可读提示；信任对话框那一行（注册点 ③⑤⑥⑦⑧ + ProjectTrustDialog） | 组件测试 + 全量 `npm test` |
| **M5 文档与收尾** | mcp-settings.md / mcp-add.md 新小节、AGENTS.md 两张清单、touchpoints 表、ADR 0006「Amended (fork)」一段；e2e 冒烟（现有 e2e 无 MCP 覆盖，可选） | 全量三件套 |
| **后续（可选）** | 轮换后让开放会话立刻重连（§5.5 的 host 通知）；粘贴面板的「Read it from a variable」换成同一套来源下拉；Windows / Linux 存储 | — |

每段完成口径：`node_modules/.bin/tsc --noEmit`、`npm run lint`、`npm test`（按 touchpoints 文档的隔离配方：剥掉 app 继承的 `PI_WEB_*` / `PI_WEB_HOSTNAME`，输出重定向到文件再抽摘要）。版本号不动（未发布不新增）；push / 发版由用户决定。

## 11. 测试策略

- **纯函数单测**：表单 ↔ config 往返；转义；T1/T2 生成 ↔ 解析对称（含 `-` 开头名字、含非法字符拒绝、service 不以 `pi-web.mcp.` 开头不算托管）；custom 识别（用户现有三种手写法）；`hostUnsetVariables`（空串 = 未设置）；补丁合并（`keep`、未发的键保留、遮罩标量、删除行、「只改描述 → 其余字节不变」）。
- **字节契约**：表单产出的 entry 经写入器写出的字节 = SDK `addMcpServerConfig` 写出的字节（沿用 `lib/mcp-config-file.test.mjs` 的做法）；编辑后的字节 = SDK `updateMcpServerConfig` 语义之外的「原地替换」预期（自建 fixture）。
- **路由测试**：与现有 `app/api/mcp/route-add.test.mjs` 同一套隔离（临时 agent dir、临时 HOME），store 用假实现覆盖：成功、密钥文本非法、store 不可用 / 超时、冲突、`entry-changed`、改名 `name-taken`、全局/项目规则（含 `https://u:p@host` 与 `--api-key` 参数进项目 → `secret-global-only`）、`PI_WEB_PASSWORD`、`trustFolder` 时钥匙串失败收回信任、`forget` 的 `not-managed` / `in-use` / `missing`。
- **模板语义测试**：用 `/bin/sh` 跑 T2，条目不存在时断言「无输出 + 非零退出」（§3 的实测固化成测试，不依赖真钥匙串）。
- **真 `security`（opt-in，`PI_WEB_TEST_KEYCHAIN=1`）**：显式 scratch keychain 路径作**最后一个参数**（argv 模式实测会遵守），service 带随机后缀；`security create-keychain` 可能把 scratch 加进用户搜索列表——`finally` 里删文件、前后用 `list-keychains -d user` 断言恢复原状、对 `login.keychain-db` 显式传路径只查属性（不带 `-w`）断言无残留、每个 spawn 带超时、发现旧 scratch 文件就拒绝运行；**绝不用提示模式、绝不碰登录钥匙串、绝不在 CI 默认跑**。
- **组件测试**：渲染、来源切换、预览只隐藏密码框的值、编辑行的 `keep`、改名警告、各拒绝原因的文案、编辑模式不显示「粘贴导入」。
- i18n registry 测试覆盖新键（六个包都要有）。
- 既有红线：不对 dev server 或真实 `~/.pi/agent` 做写入测试。

## 12. 备选与否决理由

| 备选 | 否决理由 |
|---|---|
| 只在粘贴面板的补全字段上加一个「Keychain」勾选 | 用户仍得先造一段带占位符的 JSON / 命令行；解决不了「编辑」；只能作为后续统一来源词汇的落点 |
| 环境变量路线（`launchctl setenv` / LaunchAgent plist） | 要重启 app（会杀掉运行中的会话）；plist 里明文落盘；会话 01a2ab0a 已否决 |
| pi-web 自己的加密密钥文件（`~/.pi/pi-web-secrets.json`，密钥在钥匙串） | pi CLI 读不了 → CLI 连不上该服务器，违背 ADR 0006「Pi Web 与 CLI 共用 mcp.json」 |
| `security` 提示模式 + stdin（避开 argv） | 本机实测不可靠（§3） |
| JXA / Swift 辅助进程用 `SecItemAdd`（密钥走 stdin） | 条目由别的进程创建，ACL 不信任 `/usr/bin/security` → 无头进程每次读取都弹 GUI 授权框直到超时；复杂度高，收益只是 argv 那 50 ms |
| 按服务器名命名钥匙串条目 + 跨文件引用扫描防冲突 | 全局 `foo` 与项目 `foo` 合法并存，扫描只看得到两份文件；随机后缀更简单也更稳（审核 M6） |
| 清理解析缓存（v1 的 §5.5） | MCP 路径根本不缓存（审核 B1）；`#v2` 代数注释的退路一并作废 |
| 表单做成独立模态对话框（注册点更少） | 同一个表单两种心智模型；粘贴面板已是「右侧面板替换详情」的先例；注册点只差几行 |

## 13. 已拍板（2026-12-25，用户决定）

1. **默认来源**：macOS 上密钥样的行默认 **Keychain**（§5.1）。
2. **节奏**：**先做 M1–M2**（后端地基 + 列表诊断 + 保存路由），验证通过后再做 M3–M4 的表单 UI（§10）。
3. **删除服务器时的钥匙串条目**：**默认保留 + 显式「忘记」**（§5.6，保 Undo 60 s）。
4. **上游**：**只做 fork**，不推上游。按 fork-local 文件 + 注册点的方式长期维护，注册点在 `docs/fork-upstream-touchpoints.md` 登记；不为上游标准重组代码，文档与 ADR 修订按 fork 惯例（中文方案 + `AGENTS.md` 两张清单 + ADR 0006「Amended (fork)」一段）。
5. **命名**（可逆的小决定，按方案默认走，用户可随时改）：service `pi-web.mcp.<server>.<随机后缀>`、account 用现有字段标签写法（`headers.Authorization`）。现有手工条目（`pi-strata-hub-key` 等）不动，只在详情里识别为「自定义命令」。
6. **轮换后让开放会话立刻重连**：不进首期，留在 §5.5 的后续可选增强。

## 14. 已知限制（实施时写进用户文档）

- 仅 macOS 有钥匙串后端；其它平台「钥匙串」选项仍列出但置灰、不可选，并说明「此主机上没有可用的登录钥匙串」（实施修正：不是不出现；已有的托管引用仍可识别，编辑只给 Keep / Replace）。
- 密钥文本必须是可打印 ASCII、无首尾空白（`security` 的输出编码与 pi 的 `.trim()` 所限）。
- 轮换后 Test、新会话、任何重连都立刻用新值；**仍连着的旧会话在它下次重连前用旧值**（按一次 Test 可让失败的服务器重新注册；让健康连接也重连属后续增强）。
- 登录钥匙串处于锁定状态时连接会超时失败（期间 pi-web 事件循环被阻塞最长 10 s），解锁后恢复。
- 托管引用可被识别、轮换、忘记；用户手写的钥匙串命令只做展示识别，pi-web 不改不删。
- 项目文件里的钥匙串引用不超出既有信任边界，但详情页保留警告、信任对话框会把它说清楚；提交进仓库的引用只在创建它的 Mac / 账户上可用。
- 改名会让该服务器的 OAuth 登录态失效（凭据按名字存）、工具命名空间变化。
- 编辑可 Undo 60 s；删除后钥匙串条目保留，直到显式「忘记」。
