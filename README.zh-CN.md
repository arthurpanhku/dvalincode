<p align="center">
  <img src="assets/logo.png" alt="DvalinCode" width="480">
</p>

<p align="center">
  <a href="README.md">English</a> · <b>中文</b> · <a href="https://dvalincode.dev/zh/">dvalincode.dev</a>
</p>

<p align="center">
  <a href="https://github.com/arthurpanhku/dvalincode/releases/latest"><img src="https://img.shields.io/github/v/release/arthurpanhku/dvalincode?style=for-the-badge&color=818cf8&label=Release" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-green?style=for-the-badge" alt="License"></a>
  <a href="https://scorecard.dev/viewer/?uri=github.com/arthurpanhku/dvalincode"><img src="https://api.scorecard.dev/projects/github.com/arthurpanhku/dvalincode/badge" alt="OpenSSF Scorecard"></a>
</p>

<h3 align="center">扫描器找问题，Agent 写修复，Dvalin 判定修复是不是真的。</h3>

<p align="center">开源、供应商中立的安全修复裁判。<br>每一次判定都在你的机器上完成，也留存在你的机器上。</p>

你的编码 Agent 说它修好了漏洞，Dvalin 来核实：用你 CI 门禁本来就在跑的扫描器重新扫描，
亲自运行你项目自己的测试，看退出码。判定里没有任何模型的意见，写修复的那个模型更没有。
你拿到的是一份 **Verified Fix Record**：一个很小的 JSON 文件，任何人都能离线复验。

把它指向这个改动，问那个唯一要紧的问题：

```sh
npx dvalincode verify-pr    # 不用安装，不用账号，不用 API Key，不用配置
```

它会先自己弄清楚要判的是什么——这个改动是从哪个 base 切出来的、它声称修复了哪些
漏洞、是谁写的——然后确认那些 finding 当初确实存在，重新扫描修复后的代码，运行你项目
自己的检查，查这个改动有没有在让扫描器闭嘴而不是修代码，最后用一个词回答：

```
✅ DVALIN VERDICT: VERIFIED
   The repair held up here. Merge on the evidence below, not on this word alone.

   base: main @ 737645e33900 (merge base) · found via default-branch
   head: fix/eval @ 560bf5ba1055
   executor: dependabot (github-actions-event, recorded and not consulted)
   claim read from: pull request body (workflow event)
```

在 workflow 里它一个参数都不需要：PR 的信息直接读 GitHub 已经写好的 event 文件。
下面所有内容，都是同一套机器，只是每个部件改成手工指定。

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
写的修复，判定标准都一样。内置规则让你什么都不装也能完成第一次扫描；修复则交给你已经在用的
Agent —— Dvalin 自己不写修复，因为同时当选手和裁判正是它要避免的事。

模型厂商的安全 Agent 在一个产品里完成发现、修复和验证，依赖的是该厂商自己的模型和 API。
Dvalin 可以导入它们的发现，并像对待其他修复一样判定它们的修复。它自己的判定有三点不同：

- **开源。** 得出判定的代码以 MIT 许可开源，默认使用的扫描器也都是开源的。裁判用的每一条
  规则，你都能读、能自己跑、能 fork。
- **供应商中立。** 任何 Agent、任何扫描器、任何模型 provider 都行，也可以完全不用模型。
  得出判定不需要账号、不需要 API Key，也不需要任何厂商的云。
- **留存在本地。** 扫描结果、Dvalin 跑过的检查、fix record，以及记录判定过程的哈希链日志，
  都留在你的仓库和 `~/.dvalincode/` 里。默认情况下，判定不会把任何代码发出去；会上传源码
  的引擎（比如 Snyk Code）只有在你点名时才会运行。

## 判定为什么站得住

- **判定里没有模型。** 依据是 Dvalin 自己启动的进程返回的退出码，以及与你 CI 门禁相同
  的引擎复扫的结果。它从不问修复方修得怎么样。
- **修复方没法挪球门。** 改动自己新增的忽略项（`.snyk`、`nosemgrep`、`nosec` 等）在判定
  这次改动时不算数。在 CI 里，检查项、门禁和扫描器都取自基线提交，PR 没法放宽用来判它
  的规则。
- **让扫描器闭嘴不算修复。** 把 sink 换成同类写法（`eval` → `new Function`）、删掉有漏洞
  的文件、删测试或删断言，都判为不通过。
- **把能抓住它的东西关掉，也不算。** 测试还留在 diff 里，但前面加了 `it.skip`、
  `@pytest.mark.skip` 或 `t.Skip()`；`"test"` 脚本被改成 `exit 0`——命令取自 base
  commit，但命令**运行什么**不是；workflow 里加了 `continue-on-error: true`、`|| true`、
  `fail-on: none`，或者干脆把安全那一步删了。扫描器的规则文件在判定扫描前会被还原成 base
  commit 的版本，和 ignore 文件一样：改弱规则和忽略路径，到达的是同一个地方。
- **代码修复必须有复现。** 模式匹配总能绕开：`globalThis['eval'](x)` 能让针对 `eval(x)` 的规则
  不再报告，却同样可被利用。所以对代码类 finding，必须有测试在未修复的代码上失败，在修复后原样
  通过；Dvalin 会亲自在两个版本上运行改动自带的测试。没有这样的测试，扫描再干净也只判
  NOT DETERMINED。依赖升级不需要。
- **证明可以带走。** 记录离线就能复验，不需要工作区，也不需要联网。在 CI 里，runner 可以
  重新执行验证，并对它观察到的结果签名。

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

### “verified”是什么意思，不是什么意思

这份记录刻意只说很窄的事：*这些 finding 原本存在；改动之后，复扫不再报告它们；这些命令
运行过，Dvalin 观察到了这些退出码。* 它没有说代码是安全的。每份记录都带着这次扫描的覆盖
范围（`complete`、`partial` 或 `unknown`）。没有任何检查能确认的修复不会通过；消除了一个
finding 却引入另一个的修复会记为 `regressed`。规避检测基于已知模式，局限列在
[诚实的差距](docs/SECURITY-AGENT-STRATEGY.md#honest-gaps-today)里（英文）。
[开放规范 FVP-1 →](docs/spec/FIX-VERIFICATION.md)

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
[Claude Code Skill →](integrations/claude-code/README.md#skill) ·
[Codex 与 Claude Code 插件 →](integrations/dvalin-security/)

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

传入 `fix-record:`，runner 会复验这份记录，再把结果贴在 diff 旁边；加上 `reverify: true`，
runner 会亲自重新执行一遍验证。GitLab CI 和 pre-commit 的用法见 [CLI 指南](docs/zh/cli.md)。

**在别人的机器人修复上。** Dependabot、Copilot Autofix、Snyk 每天都在开修复 PR：
每个都声称自己修好了什么，却不附任何证据，而点下合并的人根本无从核实。
`referee: 'true'` 会读出 PR 自己声明的漏洞编号，确认这些问题在 base 提交上真的存在、
在 head 上确实消失，跑一遍你自己的检查，然后签发一份记录——
而当 PR 根本没有声明任何可核实的内容时，它报告的是 **NOT DETERMINED**，不是「已确认」。

所有表面（CLI、Agent 调用的 MCP 工具、GitHub Action 的输出、桌面端）都只用同一套
三态和同一组退出码：**VERIFIED**（0）、**FAILED**（5）、**NOT DETERMINED**（6）。
第三态才是关键——「没发现问题」和「已证明修复成立」是两句不同的话，把它们写成同一个词
的工具，比没有工具更糟。
[原理 →](docs/zh/cli.md) · [工作流示例 →](docs/examples/dvalin-referee.yml)

**在终端里。** 让 Dvalin 驱动修复方，直到门禁能够通过：

```sh
dvalincode dvalin . --until-clean --max-rounds 3 --executor codex
```

每一轮，Dvalin 都会重新扫描、运行你的检查，只把还没解决的问题发回给执行方。修复通过验证、
轮数用完或进展停滞时，循环停止；无论哪种结局，都会签发一份 fix record。

### 它能接进的一切

这里没有任何一样是 Dvalin 专有格式，也不需要账号、API key 或任何托管服务。

| | |
|---|---|
| **Agent** | MCP server;`mcp-install` 为 Codex、Cursor、VS Code、Claude Code、Gemini CLI、OpenCode 写好配置;`agents connect` 自动找出装了哪些 |
| **扫描器** | Semgrep · CodeQL · Trivy · OSV-Scanner · Snyk Code · Snyk OSS，与内置规则并列 |
| **导入** | 任何 SARIF 2.1 报告，以及封装好的 Codex Security 扫描结果 |
| **导出** | SARIF 2.1，供 GitHub code scanning 使用 |
| **CI** | GitHub Action、GitLab 模板、pre-commit 钩子 |
| **记录** | [FVP-1](docs/spec/FIX-VERIFICATION.md) 加一份 [JSON Schema](docs/spec/fix-record.schema.json)，从未运行过 Dvalin 的读者也能离线重新推导 |
| **安装** | npm · Homebrew · macOS/Linux/Windows 单文件二进制 |

**我们欢迎集成。** 如果你用的扫描器、Agent、CI 系统或策略引擎不在上面这张表里，请提一个
issue —— 对这部分项目来说，一个真实用例的价值超过我们自己的任何猜测。
[全部集成方式 →](integrations/)

## 一次真实运行

<p align="center">
  <img src="assets/dvalin-verdicts.png" alt="dvalin verify-pr 对 joblib 修复 CVE-2022-21797 的三个版本的判定：#1321 测试通过但仍在调用 eval，判 FAILED；#1327 原样合并的版本判 NOT DETERMINED；#1327 加上一条修复前失败、修复后通过的测试，判 VERIFIED" width="100%">
</p>

joblib 曾把 `pre_dispatch` 参数直接交给 `eval` 执行
（[CVE-2022-21797](https://nvd.nist.gov/vuln/detail/CVE-2022-21797)）。
[#1321](https://github.com/joblib/joblib/pull/1321) 作为修复被合并：它保留了 `eval`，只是去掉了
内置函数。joblib 的测试全部通过，但我们的攻击仍能执行 shell 命令。一周后，维护者在
[#1327](https://github.com/joblib/joblib/pull/1327) 里彻底换掉了 `eval`，攻击随之失效。

| | 测试通过 | 攻击仍然有效 | Dvalin |
|---|:---:|:---:|---|
| #1321 | ✓ | **是** | **FAILED**：`eval` 还在 |
| #1327 | ✓ | 否 | **NOT DETERMINED**：自带的测试只测新函数，没有一条能在旧代码上断言失败 |
| #1327 + 一条攻击 `Parallel` 的测试 | ✓ | 否 | **VERIFIED**：这条测试修复前失败，修复后通过 |

图中是每份报告里决定结论的几行，一字未改。我们额外加了 Dvalin 策略文件、
一行说明修复了哪条规则、哪个文件的声明，以及那条攻击测试。joblib 有三条测试要打开本地
套接字，会被 Dvalin 的沙箱拦下，因此没有运行。
[自己跑一遍 →](scripts/capture-joblib-verdicts.mjs)

## 安装

Dvalin 随 `dvalincode` 包发布，两个命令指向同一个程序：`dvalin`，以及保留为别名的
`dvalincode` —— 因为这个名字已经出现在 Homebrew、pre-commit 钩子和 `npx` 命令里。

**CLI**（macOS · Linux · Windows）：

```sh
curl -fsSL https://raw.githubusercontent.com/arthurpanhku/dvalincode/main/scripts/install.sh | bash
```

Homebrew、Windows 和手动下载见 [CLI 指南](docs/zh/cli.md)。

[Code signing policy（代码签名政策）](docs/CODE-SIGNING.md) · [隐私说明](docs/PRIVACY.md)。
正在准备 SignPath Foundation 免费 Windows 签名申请，尚未确认获批或启用正式签名。

[每个版本的新功能 →](docs/zh/whats-new.md)

## Dvalin 适合你吗？

**适合，如果**

- 编码 Agent 正在修你扫描器报出的问题；
- 你用不止一个 Agent 或扫描器，想要一个统一的判定；
- 你必须向审计方证明某个修复真的有效；
- 判定必须公开透明、不依赖任何一家 AI 厂商，并且留在你自己的机器上。

**大概不适合，如果**

- 你要找的是编码 Agent：用 Claude Code、Codex 或 opencode，再把 Dvalin 接进去；
- 你要的是最广的漏洞发现能力：用专门的扫描器或 AI 安全 Agent；
- 你只用一个扫描器配它自家平台的自动修复，也没人要求你拿出证明。

## 文档

- [CLI 指南](docs/zh/cli.md)：门禁、修复循环、CI、MCP 和无头运行
- [信任与治理](docs/zh/trust.md)：组织策略、审计日志、威胁模型和证据
- 以下页面目前只有英文：[验证是怎么工作的（FVP-1）](docs/spec/FIX-VERIFICATION.md)、
  [Dvalin 安全工作区](docs/DVALIN.md)（扫描器、SARIF 和 Codex Security 导入）、
  [安全战略](docs/SECURITY-AGENT-STRATEGY.md)（Dvalin 在哪里竞争，在哪里不竞争）

## 贡献

欢迎贡献。环境搭建、治理规则和源码构建见 [CONTRIBUTING.md](CONTRIBUTING.md)。感谢每一位
帮过忙的贡献者：[@arthurpanhku](https://github.com/arthurpanhku)、
[@shivasb42](https://github.com/shivasb42)、[@adity982](https://github.com/adity982)、
[@weed33834](https://github.com/weed33834)、[@webdevsamran](https://github.com/webdevsamran)、
[@dchaudhari7177](https://github.com/dchaudhari7177) 和
[@TayfurYldz](https://github.com/TayfurYldz)
（[完整贡献记录](https://github.com/arthurpanhku/dvalincode/graphs/contributors)）。

## License 与致谢

MIT，详见 [LICENSE](LICENSE)。DvalinCode 是独立项目，与本文提到的任何厂商或项目（包括
Anthropic、OpenAI 和 GitHub）都不存在从属、赞助或背书关系。启发过它的公开研究、开源项目
和标准，完整致谢见 [docs/REFERENCES.md](docs/REFERENCES.md)。
