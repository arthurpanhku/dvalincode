---
layout: home

hero:
  name: DvalinCode
  text: 扫描器找问题，Agent 写修复，Dvalin 来判定
  tagline: 开源、供应商中立的安全修复裁判。Dvalin 用你 CI 本来就在跑的扫描器重新扫描、亲自跑你的测试、看退出码 —— 全部在你的机器上完成 —— 然后交给你一份任何人都能离线复验的记录。
  image:
    light: /logo-light.png
    dark: /logo-dark.png
    alt: DvalinCode
  actions:
    - theme: brand
      text: 30 秒试用
      link: '#install'
    - theme: alt
      text: 验证是怎么做的
      link: /spec/FIX-VERIFICATION
    - theme: alt
      text: GitHub
      link: https://github.com/arthurpanhku/dvalincode

features:
  - icon: ⚖️
    title: 判定里没有模型
    details: 依据是 Dvalin 自己启动的进程返回的退出码，以及与你 CI 门禁相同的引擎复扫的结果。它从不问修复方修得怎么样。
    link: /spec/FIX-VERIFICATION
    linkText: 开放规范
  - icon: 🥅
    title: 修复方没法挪球门
    details: 改动自己新增的忽略项在判定这次改动时不算数。在 CI 里，检查项、门禁和扫描器都取自基线提交，PR 没法放宽用来判它的规则。
    link: /zh/cli
    linkText: 和 CI 同一把尺子
  - icon: 🔇
    title: 让扫描器闭嘴不算修复
    details: 把 sink 换成同类写法、删掉有漏洞的文件、删测试或删断言，都判为不通过。对代码类 finding，测试必须在修复前失败、修复后原样通过。
    link: /zh/cli
    linkText: 修复循环
  - icon: 🔏
    title: 证明可以带走
    details: Verified Fix Record 用 <code>dvalin verify-fix</code> 离线就能复验，不需要工作区，也不需要联网。在 CI 里，runner 可以重新执行验证，并对观察到的结果签名。
    link: /zh/cli
    linkText: 重新执行并签名
  - icon: 🔓
    title: 开源，留在本地
    details: 得出判定的代码以 MIT 许可开源，并在本地运行。不需要账号、API Key 或任何厂商的云 —— fix record 和判定过程的日志都留在你手里。
    link: /zh/trust
    linkText: 信任与治理
  - icon: 🔌
    title: 供应商中立
    details: Claude Code、Codex、Cursor 等 MCP 客户端可以直接调用 Dvalin；Semgrep、Snyk、CodeQL、Trivy、OSV-Scanner、Codex Security 或任何 SARIF 生产者，都接入同一个门禁。判定本身完全不需要模型。
    link: /zh/cli
    linkText: 集成
---

## 它要终结的循环

扫描器拦下了你的 PR。你把 finding 交给编码 Agent，它的补丁回到 CI，又被扫描器拦下：
问题还在，补丁引入了新问题，或者 Agent 让扫描器闭了嘴，代码却没修好。于是有人一轮又
一轮地手动转述扫描结果、手动 rebase。

Dvalin 在这个循环里坐裁判席。它把还没解决的问题准确告诉修复方，每一轮都用 CI 的同一把
尺子来判，修复站得住才停。

## Dvalin 的位置

| | 找问题 | 写修复 | 判定修复是否成立 |
|---|:---:|:---:|:---:|
| **扫描器**：Semgrep、Snyk、CodeQL、Trivy、OSV-Scanner | ✓ | | |
| **编码 Agent**：Claude Code、Codex、Cursor、Copilot，或者人 | | ✓ | |
| **模型厂商的安全 Agent**：Codex Security、Claude Security | ✓ | ✓ | 在它们自己的产品里 |
| **Dvalin** | 调用你的扫描器 | 把活交给你的 Agent | ✓ 公开透明，在你的机器上 |

Dvalin 不是又一个扫描器，也不是又一个编码 Agent。它是两者之间的裁判，不管哪个 Agent
写的修复，判定标准都一样。内置规则让你什么都不装也能完成第一次扫描；内置 Agent 自带
Dvalin 的安全 Skills，也可以充当修复方。两者都是可选的。

模型厂商的安全 Agent 在一个产品里完成发现、修复和验证，依赖的是该厂商自己的模型和 API。
Dvalin 可以导入它们的发现，并像对待其他修复一样判定它们的修复。它自己的判定有三点不同：

- **开源。** 得出判定的代码以 MIT 许可开源，默认使用的扫描器也都是开源的。裁判用的每一条
  规则，你都能读、能自己跑、能 fork。
- **供应商中立。** 任何 Agent、任何扫描器、任何模型 provider 都行，也可以完全不用模型。
  得出判定不需要账号、不需要 API Key，也不需要任何厂商的云。
- **留存在本地。** 扫描结果、Dvalin 跑过的检查、fix record，以及记录判定过程的哈希链日志，
  都留在你的仓库和 `~/.dvalincode/` 里。默认情况下，判定不会把任何代码发出去；会上传源码
  的引擎（比如 Snyk Code）只有在你点名时才会运行。

## 30 秒试用 {#install}

```sh
npx dvalincode security scan .    # 不用安装，不用账号，不用 API Key
```

想长期使用，就安装 CLI，并运行完整的扫描器组合：

```sh
curl -fsSL https://raw.githubusercontent.com/arthurpanhku/dvalincode/main/scripts/install.sh | bash
dvalincode trust
dvalincode dvalin . --scanners builtin,semgrep,trivy,osv-scanner
```

这条 Dvalin 命令会运行内置规则，以及 `PATH` 中已安装的受支持开源引擎。
加上 `--fix --verify --record fix-record.json` 可以准备聚焦修复、运行测试，
并写出那份记录。这份记录可以直接交给任何人：

```sh
dvalin verify-fix fix-record.json
```
```
Fix record 2c9d71ac03e0 · VERIFIED · scan-and-checks
  executor: claude-code (recorded, not consulted)
  targets: 1 before · 0 remaining
  coverage: complete → complete
  introduced: 0 (gate high/new)
  outcome: verified
  ✓ test: npm run test (exit 0)
  ✓ reproduce: node --test tests/injection.test.js (exit 0)
  reproduction: reproduced · tests/injection.test.js (exit 1 before, 0 after)
  audit: run verify-36509f42 @ 414644c75af0
```

Windows 构建和各平台手动下载见
[Releases 页面](https://github.com/arthurpanhku/dvalincode/releases/latest)，
每个压缩包都附带 `SHA256SUMS.txt` 和构建来源证明（provenance attestation）。

## “verified”是什么意思，不是什么意思

这份记录刻意只说很窄的事：*这些 finding 原本存在；改动之后，复扫不再报告它们；这些命令
运行过，Dvalin 观察到了这些退出码。* 它没有说代码是安全的。每份记录都带着这次扫描的覆盖
范围（`complete`、`partial` 或 `unknown`）。没有任何检查能确认的修复不会通过 ——「没东西
可跑」不算通过；消除了一个 finding 却引入另一个的修复会记为 `regressed`。规避检测基于已知
模式，局限列在[威胁模型明确不声称的部分](/THREAT-MODEL#what-this-model-deliberately-does-not-claim)里（英文）。
[开放规范 →](/spec/FIX-VERIFICATION)

## 在你已有的工具里用

**在编码 Agent 里。** Dvalin 是一个 MCP server。把它接进这台机器上的 Agent（Claude Code、
Codex、Cursor、VS Code、Gemini CLI、OpenCode）：

```sh
npx dvalincode agents connect         # 预览每个 Agent 会得到什么
npx dvalincode agents connect --yes   # 执行
```

Agent 写完修复后调用 `dvalin_verify_findings`，就能拿回一份 Verified Fix Record。

Claude Code 和 Codex 还可以加载 Dvalin 的**安全门禁 Skill**。它告诉 Agent：改动输入处理、
鉴权、密钥、查询、命令、依赖这类安全敏感代码之后，要调用 Dvalin；用最小的改动加一条回归
测试来修复；绝不靠压制 finding 过关；判定通过之前，不能说修好了。
[Claude Code Skill →](https://github.com/arthurpanhku/dvalincode/tree/main/integrations/claude-code#skill) ·
[Codex 与 Claude Code 插件 →](https://github.com/arthurpanhku/dvalincode/tree/main/integrations/dvalin-security)

**在每个 PR 上。** GitHub Action 不需要 API Key，也不需要模型：

```yaml
- uses: actions/checkout@v5
  with:
    fetch-depth: 0    # diff: true 需要 base 提交才能比较
- uses: arthurpanhku/dvalincode@v0
  with:
    fail-on: high     # 默认值；设为 'none' 则只报告不拦截
    diff: true        # 只拦这个 PR 新增的问题
```

传入 `fix-record:`，runner 会复验这份记录，再把结果贴在 diff 旁边；签发之后被改过的记录
会在那里失败，并让整个 job 失败。加上 `reverify: true`，runner 会亲自重新执行一遍验证。

**在终端里。** 让 Dvalin 驱动修复方，直到门禁能够通过：

```sh
dvalincode dvalin . --until-clean --max-rounds 3 --executor codex
```

每一轮，Dvalin 都会重新扫描、运行你的检查，只把还没解决的问题发回给执行方。修复通过验证、
轮数用完或进展停滞时，循环停止；无论哪种结局，都会签发一份 fix record。
[CLI 指南 →](/zh/cli)

## 一次真实运行

![dvalin verify-pr 对 joblib 修复 CVE-2022-21797 的三个版本的判定：#1321 测试通过但仍在调用 eval，判 FAILED；#1327 原样合并的版本判 NOT DETERMINED；#1327 加上一条修复前失败、修复后通过的测试，判 VERIFIED](/dvalin-verdicts.png)

对真实上游提交的三次判定 —— joblib 修复 CVE-2022-21797 的三个版本。第一个仍在调用
`eval`，而它的测试照样通过,所以判 `FAILED`。第二个是实际合并进去的修复，但没有任何一条
测试能抓住这个漏洞：`NOT DETERMINED`。第三个补上了一条修复前失败、修复后通过的测试 ——
三者之中只有它通过验证。

## 接进你已经在用的东西

Dvalin 的位置是嵌进别人的工作流，而不是取代它。这里没有任何一样是 Dvalin 专有格式。

| 接入点 | 方式 |
|---|---|
| **Pull Request** | [GitHub Action](https://github.com/arthurpanhku/dvalincode/blob/main/action.yml) 对 diff 设门禁，也能自己重新执行一遍验证。另有 GitLab 模板。 |
| **编码 Agent** | `dvalin mcp-serve` 是一个 MCP server;`dvalin mcp-install codex\|cursor\|vscode\|claude-code\|gemini\|opencode` 写好配置,`dvalin agents connect` 自动找出装了哪些。 |
| **扫描器** | Semgrep、CodeQL、Trivy、OSV-Scanner、Snyk 可与内置规则并列作为引擎运行。任何 SARIF 2.1 报告都能导入。 |
| **Code scanning** | 扫描结果可导出为 SARIF,供 GitHub code scanning 使用。 |
| **Pre-commit** | 面向 `pre-commit` 框架的[钩子](https://github.com/arthurpanhku/dvalincode/blob/main/.pre-commit-hooks.yaml)。 |
| **其他任何东西** | 记录就是一个小 JSON 文件,有公开的 [schema](/spec/FIX-VERIFICATION),从未运行过 Dvalin 的读者也能离线重新推导。 |

如果你想接的东西不在上面，值得提一个 issue —— 这部分最需要别人的真实用例来改进。

## 信任与治理

一份判定的分量，取决于签发它的运行时是否可信。组织策略划定 Dvalin 能做什么，每次运行都
以哈希链写入防篡改审计日志。判定不咨询任何模型，所以也就没有需要信任的模型。
[信任与治理 →](/zh/trust) · [威胁模型 →](/THREAT-MODEL)

## 代码签名政策

请阅读 [Code signing policy（代码签名政策）](/CODE-SIGNING) 和[隐私说明](/PRIVACY)。
正在准备 SignPath Foundation 免费 Windows 签名申请，尚未确认获批或启用正式签名。

## Dvalin 适合你吗？

**适合，如果……**

- 编码 Agent 正在修你扫描器报出的问题；
- 你用不止一个 Agent 或扫描器，想要一个统一的判定；
- 你必须向审计方证明某个修复真的有效；
- 判定必须公开透明、不依赖任何一家 AI 厂商，并且留在你自己的机器上。

**大概不适合，如果……**

- 你要找的是编码 Agent —— 用 Claude Code、Codex 或 opencode，再把 Dvalin 接进去；
- 你要的是最广的漏洞发现能力 —— 用专门的扫描器或 AI 安全 Agent；
- 你只用一个扫描器配它自家平台的自动修复，也没人要求你拿出证明。

> 📖 除 CLI、桌面应用、内置 Agent、信任与治理和新功能页面外，文档正文目前为英文。
