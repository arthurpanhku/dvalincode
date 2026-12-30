# 新功能

[English](../whats-new.md) · **中文**

每个版本的亮点，按从新到旧排列。每个版本的全部改动见 [Releases 页面](https://github.com/arthurpanhku/dvalincode/releases)。

## 🧪 v0.32.0 —— 原本就失败的测试不再左右判定

**如果你的项目有本来就失败的测试，或者在 Mac 上有用到 Unix 套接字的测试，请升级。** 这两种情况都会让
Dvalin 把真修复判为 `FAILED`。它们是我们在判定[十个外部项目的修复](/zh/blog/ten-fixes-from-other-projects)时发现的。

- **原本就失败的检查，不再算在这次改动头上。** 检查失败时，Dvalin 会在改动前的代码上再跑一遍，并逐个比较
  失败的测试名。如果它们以前也全都失败，结论是 `NOT DETERMINED` 而不是 `FAILED`。它也不会是 `VERIFIED`，
  因为本来就失败的测试，证明不了这次改动没有弄坏东西。只要有一个新的失败，仍然判 `FAILED`。
- **在 macOS 上，测试可以使用自己的 Unix 套接字了。** 套接字必须直接放在 Dvalin 为每次检查新建的临时目录下。
  其他程序的套接字，例如 Docker 和 ssh-agent，仍会被拦下。

**升级前请注意：**

- **GitHub Action 的 `referee` 会多放行一类 PR。** 没有声明修复的 PR，过去只要检查失败就会被拦下；现在如果
  这些检查原本就失败，它会通过。声明了修复的 PR 不变，仍然只有 `VERIFIED` 才能通过。如果你的工作流使用
  `@v0`，不用改任何东西就会用上新行为。
- **失败的检查要跑两遍，** 所以这类运行耗时更长。
- **在 macOS 上，检查会得到新的 `TMPDIR`，** 并且不能再删除或改名该目录以外的套接字文件。设置了
  `network: off` 时临时目录不变，所有套接字照旧被拒绝。
- **修复记录里，失败的检查可能多出一个 `before` 字段。** 旧版 Dvalin 能接受这种记录，但会显示为 `FAILED`。

**已知限制：**

- 项目原本就有失败的测试时，升级 Node 或 Python 依赖仍会判 `FAILED`。因为只装了新版本，Dvalin 无法分辨哪些
  测试以前就失败。
- 比较时需要知道失败测试的名字，目前只能读懂[常见测试工具](cli.md)的输出。
- 在 macOS 上，套接字如果放在临时目录的子目录里、工作区里，或 `/tmp/app.sock` 这类固定路径，仍会被拒绝。

---

## 🔧 v0.31.4 —— 减少对真修复的误判

**如果你在 Mac 上验证修复，或者会先构建项目再验证，请升级。** 我们用 v0.31.3 判定了开源项目的 10 个
真实修复，其中 4 个被误判为 `FAILED`。这个版本修好了 Dvalin 自身的两个原因。它们只会冤枉真修复，不会
放过假修复。

- **在 macOS 上，测试可以启动本地服务了。** 过去 Dvalin 的沙箱会拦下所有连接，连测试访问自己启动的服务也
  不行，所以许多 Web 项目无法通过。现在检查可以使用本机端口，直接连接其他机器仍会被拦下。
- **构建产物不再算作新漏洞。** 如果工作目录里有被 Git 忽略的文件，例如编译生成的 `lib/`，`verify-pr` 和
  GitHub Action 可能会把其中的旧问题报成新问题。现在这些问题不再计入“新增”，报告会列出相关文件。被忽略
  但仍然提交了的文件照样计入。

**在 macOS 上升级前请注意：** 被审查的代码现在也能连到你 Mac 上运行的其他服务，例如没设密码的数据库，
或者能通往外网的本地代理。如果测试服务监听所有地址，局域网里的其他机器也可能连得到。想保持原来的行为，
请在[策略](../POLICY-REFERENCE.md#network-posture)中设置 `network: off`；这也会让外部扫描器离线运行。

**已知限制：** 在 macOS 上，使用 Unix 套接字的测试仍会在沙箱里失败。（v0.32.0 起可以使用测试自己的套接字。）

---

## 🔧 v0.31.3 —— 仅维护更新

**Dvalin 的行为没有任何变化。** 如果你已在使用 v0.31.2，不必急着升级。如果你还在用 v0.31.1 或更早版本，
并让 Agent 通过 MCP 验证修复，请升级以获得 v0.31.2 的安全修复
（[GHSA-gcf7-pqfm-jxgm](https://github.com/arthurpanhku/dvalincode/security/advisories/GHSA-gcf7-pqfm-jxgm)）。

- **Dvalin 自身的测试更稳定了。** 过去有两个测试会重建其他测试正在使用的文件，偶尔会无故失败。

---

## 🔒 v0.31.2 —— MCP 判定能看到已提交的修复

**如果你让编程 Agent 通过 Dvalin 的 MCP 服务验证修复，请升级。** 如果你只用 CLI 或 GitHub Action，
这个版本对你没有影响。

- **安全修复：经 MCP 验证时，把漏洞藏起来也可能被判为 `verified`。** `dvalin_begin_verification` 没有记录
  工作开始时的提交。如果 Agent 先提交修复，再调用 `dvalin_verify_findings`，Dvalin 就会拿修复和它自己
  比较，看不到任何改动。对有漏洞的依赖，只提交一个忽略文件，或者升级依赖的同时掏空测试脚本，都会被判为
  `verified`。现在两者都判 `failed`，与 CLI 一致。受影响版本为 v0.18.0 到 v0.31.1。在 v0.28.0 及更早
  版本中，代码漏洞也能用同样的办法藏起来。详见
  [GHSA-gcf7-pqfm-jxgm](https://github.com/arthurpanhku/dvalincode/security/advisories/GHSA-gcf7-pqfm-jxgm)。
- **更正：** 这份说明最初写的是“尚未提交的修复一直判得正确”，这只适用于 v0.29.0 及之后的版本。在那之前，
  即使没有提交，也看不出测试脚本被掏空；在 v0.22.0 之前，也看不出新加的忽略文件。
- **真实的代码修复提交后也能得到 `verified` 了。** 出于同样的原因，过去即使附带了能复现漏洞的测试，提交后
  也只会得到 `not-determined`。

**你需要做的：**

- 升级后重启 MCP 客户端，让它启动新版服务。如果客户端配置里写了具体版本号，也要一并修改。
- 复查 Agent 经 MCP 验证过的修复，包括先提交再验证的，以及用 v0.28.0 或更早版本验证的。请用 v0.31.2 在该
  分支上运行 `dvalin verify-pr`。不要用 `verify-fix` 复查：错误的记录它也会接受。
- 如果旧版本创建的工作流被拒绝，并提示 “does not record the commit it started from”，请在修复之前的代码上
  重新开始，或者改用 `dvalin verify-pr`。

---

## 🔒 v0.31.1 —— 收紧在你机器上运行的检查

如果你在 Mac 上验证不完全信任的代码，或者在 `verify`、`remediate`、MCP 工具中使用了
`dvalin.policy.json`，请升级。如果你只在 Linux runner 上使用 GitHub Action，这个版本对你没有影响。

- **安全修复：macOS 上的检查不能再随意写你的磁盘。** 项目的检查就是被裁判的代码。过去它们虽然断网，
  却能改写你有权限写的任何文件。现在只能写工作区和临时目录。受影响版本为 v0.31.0 及更早版本。
  读取文件仍然不受限制。详见
  [GHSA-86jg-293q-96cj](https://github.com/arthurpanhku/dvalincode/security/advisories/GHSA-86jg-293q-96cj)。
- **安全修复：修复过程不能再解除它开始时的组织策略。** `verify`、`remediate` 和 MCP 验证工具过去会
  重新读取工作区里的 `dvalin.policy.json`，所以修复只要删掉或放宽这个文件，它的检查就不受这些限制约束。
  现在它们沿用工作开始时的策略，中途的改动只能增加限制，不能解除。受影响版本为 v0.18.0 到 v0.31.0；
  写在机器级策略里的限制不受影响。详见
  [GHSA-cg9m-mjwj-4r6p](https://github.com/arthurpanhku/dvalincode/security/advisories/GHSA-cg9m-mjwj-4r6p)。

**可能需要你调整的地方：**

- 在 macOS 上，往工作区以外写文件的检查（例如写主目录里的缓存）现在会失败，并报 “Operation not
  permitted”。请让它改用临时目录。npm、pnpm、Yarn、pytest、Go、Bun 和 uv 已经测过，无需调整；Cargo 和
  Maven 没有测过。Go 的检查会慢几秒，因为每次都使用全新的缓存。
- 如果你是有意放宽策略，请重新扫描。已经打开的工作流仍沿用原来的限制。

安全文档现在写明了沙箱何时生效。**在 Linux 上，只有设置了 `network: off` 才会启用沙箱**；默认情况下，
检查拥有你的网络和文件访问权限。详见[威胁模型](../THREAT-MODEL.md#_7-sandbox-escape)。

---

## 🔒 v0.31.0 —— PR 不能再解除对自己的限制

如果你的仓库里有 `dvalin.policy.json`，请升级。如果你没有使用组织策略，启动 `mcp-serve`
时也没有带 `--max-permission-mode`，这个版本对你没有影响。

- **安全修复：PR 现在按 base 分支的组织策略验证。** `verify-pr`、`referee` 和 `reverify` 过去读取的是
  被裁判的 PR 里的 `dvalin.policy.json`，所以 PR 只要删掉或放宽这个文件，它的检查就不受这些限制约束。
  在 Linux 上，解除 `network: off` 还会连沙箱一起去掉。现在改为从 base 提交读取，PR 改动了这个文件时
  报告会注明。受影响版本为 v0.22.0 到 v0.30.1。写在机器级策略里的限制不受影响。`scan`、`remediate`、
  `verify` 和 MCP 工具仍读取工作区里的策略，在这些场景下必须守住的限制，请写进机器级策略。
- **⚠️ 不兼容变更：无法应用的策略文件现在会让运行停止。** 过去，策略文件里 JSON 格式损坏、键名拼错或
  不认识时，整个文件会被静默跳过，其中有效的限制也一并失效。现在 Dvalin 什么都不会运行，以退出码 **3**
  结束，并指出是哪个文件、什么问题。
- **⚠️ 不兼容变更：组织策略只剩 `commands` 和 `network` 两项。** `modes`、`providers`、`models`、
  `paths`、`tools`、`mcp`、`maxToolCalls`、`maxTokens`、`maxCostUsd` 和 `unattended` 约束的是
  v0.30.0 已移除的 Agent，此后没有任何代码执行它们。`network: endpoint-only` 也已移除，请改用 `off`：
  对 Dvalin 启动的进程来说，两者效果相同。
- **⚠️ 不兼容变更：`mcp-serve --max-permission-mode` 已移除。** 它限制的是 Agent 的任务工具，而那个
  工具已经不在了。MCP 客户端的配置里如果还带着这个参数，服务将无法启动。

**升级之前：** 从策略文件（包括机器级策略）里删掉上面这些键，并把 `endpoint-only` 改成 `off`。再从 MCP 客户端
配置里去掉 `--max-permission-mode` 及其取值。策略请先在 base 分支上改好：base 上的
策略无法应用时，PR 不能被裁判。完整格式见[策略参考](../POLICY-REFERENCE.md)。

安全文档也做了订正，并删除了描述已移除控制项的页面。

---

## v0.30.1 —— 扫描与修复命令统一成一个名字

- **`remediate` 在发布的二进制上可用了。** 0.30.0 把这个命令在 `dvalincode` 入口注册成
  `dvalin`、在 `dvalin` 入口注册成 `remediate`，而只有前者会被编译进发布归档，于是
  `dvalin remediate` 在任何能装到的地方都不存在。现在两个入口都注册 `remediate`，并保留
  `dvalin` 作为别名，所以 `dvalincode dvalin`、`npx dvalincode dvalin …` 和 GitHub Action
  都照常可用。
- **Homebrew 现在同时安装 `dvalin` 和 `dvalincode`**，`brew info` 也改成了描述 Dvalin 本身，
  而不是 0.30.0 已经移除的那个编码 Agent。发布的二进制只有一个，`dvalin` 是指向它的第二个
  符号链接。

其余没有任何改动。如果你用的是 0.30.0 且只敲 `dvalincode`，这个版本对你没有影响。

---

## ✂️ v0.30.0 —— 只留下裁判

Dvalin 过去是一个包里的两样东西:安全修复的裁判,以及一个带终端界面和 Web GUI 的编码 Agent。
Agent 没有了,为它服务的一切也一并移除。

- **⚠️ 不兼容变更:内置 Agent、终端界面和 Web GUI 已移除。** `ask`、`chat`、`tui`、`run`、
  `serve`、`tools`、`run-tool`、`memory`、`provider`、`data`、`checkpoint`、`trust`、
  `policy`、`evidence`、`report`、`review`、`update` 都不再存在。`dvalincode` 仍然作为
  `dvalin` 的别名可用,被移除的命令会告诉你它的职责去了哪里,而不是报"未知命令"。
  **判定修复的部分没有任何改变** —— `verify-pr`、`referee`、`reverify`、`verify-fix`、
  `sign-fix` 和修复循环的行为与之前完全一致,旧版本签发的记录也仍然能重新推导。
- **修复由你已经在用的 Agent 完成。** `--fix` 的 `--executor` 现在是以子进程方式调用的
  Codex,并留出接入其他 Agent 的位置。Dvalin 自带 Agent 等于同时当选手和裁判,而这正是它
  自己的规范第 2 节要防止的事。移除 Agent 是消除这个冲突,而不是把它写进文档。
- **VS Code 扩展已移除。** 它从未上架任何商店,最近两个版本也没有任何面向扩展的改动。
- **运行时依赖少了四个** —— `express`、`cors`、`express-rate-limit` 和 `ws` 都是为 Web GUI
  服务的。现在只剩 `commander`、`zod` 和 `fast-glob`。本项目已公开的两份安全公告,涉及的
  代码都在这个版本里被删掉了。

没有改变的部分:判定规则、记录格式、FVP-1、GitHub Action、pre-commit 钩子、MCP 服务,以及
`dvalin agents connect`。

---

## 🔒 v0.29.2 —— 修复模型服务出站绕过

- **模型服务可能把请求重定向到你的内网** —— 让出站流量只走公网的那道守卫，过去是按地址的字符串形状判断的，
  于是像 `http://[::ffff:169.254.169.254]/` 这样的 IPv4-mapped IPv6 地址（以及 NAT64、6to4 形式）会被当成
  公网放行，而内核仍会把它路由到其中嵌入的内网地址。你给 Dvalin 配置的模型服务端点——或它返回的重定向——
  因此可能访问到回环地址、你的局域网或云厂商的 metadata 服务，并把响应读回。现在改为按解析后的地址判断，
  这些形式都会被拒绝。影响 v0.12.0 到 v0.29.1；由 @Edneam 报告。你的配置无需改动，升级即可。

---

## 🔒 v0.29.1 —— 修复签名私钥泄露

- **Action 会把签名私钥暴露给它正在检查的代码** —— 设置了 `signing-key` 时，
  v0.22.0 到 v0.29.0 会把私钥留在项目检查的环境变量里，而检查运行的正是 PR 自己的代码。使用
  `reverify: true` 时会这样，v0.28.0 和 v0.29.0 使用 `referee: true` 时也一样（后一种情况是
  2026-12-27 才补充到这里的）。只要能提交一个可以拿到你 secrets 的 PR，就可能复制私钥并用它签名。现在 Action 会等检查全部结束后，用单独的一步签名。
  **如果你用过 `signing-key`：** 请把 Action 升级到 `@v0` 或 `@v0.29.1`，用 `dvalin keygen` 生成新密钥，
  并停止信任旧公钥。只升级 CLI 是不够的；为了沿用旧规则而固定在
  `@v0.28.0` 的 Action，不要再设置 `signing-key`。从未设置过 `signing-key` 则不受影响。除非工作流使用
  `pull_request_target`，GitHub 不会把 secrets 交给来自 fork 的 PR。详见
  [GHSA-rhww-6fg4-jpvq](https://github.com/arthurpanhku/dvalincode/security/advisories/GHSA-rhww-6fg4-jpvq)。
- **检查失败时能看到原因** —— `referee`、`reverify`、`verify-pr` 和 `security verify` 会把失败检查的输出
  末尾打印到终端和 Actions 日志，并替换已知的凭据。它不会写进记录、JSON 报告或 PR 评论。

---

## ⭐ v0.29.0 新功能 —— 代码修复必须证明漏洞真的没了

扫描干净、测试通过，都不能证明漏洞已经修好。`globalThis['eval'](x)` 能让针对 `eval(x)` 的规则不再
报告，同样的测试照样通过，漏洞也照样可以利用。以前 DvalinCode 会把它判为 VERIFIED，现在不会了。

- **⚠️ 不兼容变更：代码修复必须有复现** —— 代码类问题要判 `VERIFIED`，改动必须自带一条测试：在未修复的
  代码上失败，加上修复后原样通过。Dvalin 会亲自在两个版本上运行它。没有这样的测试，结论是
  `NOT DETERMINED`。依赖升级不受影响。按新规则签发的记录是 `dvalin-fix-record/v5`；旧记录仍按签发时的
  规则复验。
- **`dvalin verify-pr`** —— 一条命令检查一个 PR，不需要任何配置。它会自己找出 base、这次改动声称修了什么、
  是谁写的，然后给出与 CI 里 referee 相同的结论。[工作原理 →](cli.md)
- **⚠️ 不兼容变更：统一为三种结论、三个退出码** —— `VERIFIED`（0）、`FAILED`（5）、`NOT DETERMINED`（6），
  CLI、MCP 工具、Action、应用和 VS Code 扩展全部一致。referee 原来的 `CONFIRMED` 和 `NOT CONFIRMED`
  不再使用，`NOT DETERMINED` 也不再以 0 退出。
- **可以只声明修了某个文件** —— `Dvalin-Declares: rule:dvalin/eval@src/app.js` 只认领这一个文件，三处
  `eval` 只修一处时，不会再因为另外两处而失败。报告会列出结论没有涵盖的文件。
- **关掉检查不算修复** —— 跳过测试、改写检查命令实际运行的内容、放松 CI 里的安全步骤，都会判失败。对扫描器
  规则文件的修改，会在判定扫描之前撤销。
- **误判更少** —— 没有提交的 `.venv` 或 `node_modules`，以及提到 `eval(...)` 的更新日志和注释，不再影响
  结论。Action 自己写出的结果文件也不再影响结论；以前只要别处还有类似问题，它们就可能让真正的修复被判失败。用 pytest 复现时，会直接使用项目自己的虚拟环境。
- **`web_search` 可选用 Keenable** —— 新增一个可选的搜索后端，不填 key 也不主动开启就不会使用。
  配置方法见当时那个版本的指南。

**升级前请注意**

- **本版本发布后，工作流会立即采用新规则，** 即使 Action 固定在旧标签上也一样，因为它默认安装最新版 CLI。
  声明修了代码漏洞却没有附带这种测试的 PR，会让 referee 任务失败，Copilot Autofix 这类机器人的 PR 很可能
  遇到。请补上一条攻击漏洞代码的测试。想暂时沿用旧规则，需要两处一起固定：
  Action 用 `@v0.28.0`，它的 `version` 参数设为 `'0.28.0'`。什么都没声明的 PR 仍会通过。
- **根据退出码 0 做判断的脚本：** 无法得出结论时，`referee` 和 `reverify` 现在以 6 退出；记录完好但修复
  没有通过验证时，`verify-fix` 以 5 或 6 退出。
- **读取 Action 输出的工作流：** 请改用 `referee-verdict`、`fix-record-verdict` 和 `reverify-verdict`。
  旧的 true/false 输出仍可使用，但表达不了第三种结论。
- **需要核验你的修复记录的人，** 要用 v0.29.0 或更高版本才能读取 v5。

**已知限制** —— Dvalin 判断不了测试触发的是漏洞本身，还是这次改动影响的其他行为；记录里会写明测试文件，供
审查者核对。在 macOS 上，需要打开本地套接字的检查会在沙箱里失败。
[威胁模型明确不声称的部分 →](../THREAT-MODEL.md#what-this-model-deliberately-does-not-claim)

---

## ⭐ v0.28.0 新功能 —— 给一个没带证据的修复做裁决

今天大部分安全修复都是机器人提的 —— Dependabot、Copilot Autofix、Snyk。它们各自声称修了什么，
不附任何可核查的东西，然后凭这句自述被合并。DvalinCode 现在可以当这个裁判：接下它的声称，
自己重新推导一遍，然后给出答复。

- **`dvalin referee`，以及 Action 里的 `referee: true`** —— 把它指向一个没有 Verified Fix
  Record 的修复。它读出这个变更声称了什么，扫描 base 和 head，在 **base** 那个 commit 的策略下
  跑项目自己的检查，然后给出三种裁决之一：`CONFIRMED`、`NOT CONFIRMED`（任务失败），或者
  `NOT DETERMINED` —— 什么都不声称，放行。判不出来的裁判会直说判不出来，而不是猜。
- **只读变更用自己的声音说的话** —— 引用文本会被剥掉，所以别人贴在回复里的某个漏洞编号，
  不会被当成这个变更声称修掉的东西。
- **一个漏洞按它所有的别名来匹配** —— 扫描器可能把 `CVE-2026-137199` 作为规则 id 报出来，
  而 `GHSA-ghv9-86vm-4v8m` 只出现在 message 里。现在 finding 会同时带上两者，从规则所链接的
  漏洞页面读出，所以用任一个编号写的声称都能匹配上。
- **`Dvalin-Declares:` —— 给人手写的修复** —— 散文不算声称。手写的修复在 trailer 里写明
  漏洞编号，`--trailers-only` 只读这一处，所以一段只是**提到**某个漏洞的描述，永远不会被当作
  对它的声称来裁决。
- **`review` 原型，以及 IDP-1 草案** —— 另外半个问题的第一版原型：不是修复是否属实，而是
  这个变更是不是人所预期的。它会报告**残留**（residue）—— 那些没有任何检查看过的变更区域 ——
  并且绝不把没有评估过的类别报成干净。*(该原型已在 0.30.0 移除;规范本身仍然有效。)*
  [IDP-1 草案 →](../spec/INTENT-DEVIATION.md)
- **Action 默认就拦截** —— `fail-on` 的默认值现在是 `high`，不再是只报告、总是放行：一个
  不可能失败的任务，没法给审查者任何东西。同时每次发布都会有一个会移动的 `v0` 标签跟上，
  工作流可以写大版本号，而不是一个很快就过期的版本号。
- **security-gate skill 可以自己装上** —— `dvalin agents connect` 会把它装进 Claude Code 和
  Codex，于是那个去修复的 agent 被告知要修根因、绝不抑制，并且在裁决通过之前不算修完。

---

## ⭐ v0.27.0 新功能 —— 两个产品：CLI 和桌面应用

DvalinCode 现在以两个产品发布，底下是同一个引擎；两者各自发布、各自安装、各有文档。

- **安装脚本一次只装一个产品** —— `curl … install.sh | bash` 只装 CLI。在 macOS 上，
  `curl … install.sh | bash -s -- --gui` 只装 `DvalinCode.app`，不改 `PATH`。装 CLI 时
  不再顺带装桌面应用，`DVALINCODE_NO_APP` 也随之移除。
- **桌面应用有了 Windows 安装包** ——
  `dvalincode-gui-v*-windows-x64-setup.exe` 按用户安装到 `%LocalAppData%\Programs\DvalinCode`，
  不需要管理员权限、不弹 UAC，会创建开始菜单项和卸载项；缺少 Microsoft Edge WebView2 Runtime
  时会一并安装。`.exe` 现在带图标和版本信息，也不会在应用窗口旁边多开一个控制台窗口。
- **每个桌面版发布前都先在 Windows 上试一遍** —— 发布流程会先安装应用、启动它，确认窗口加载出
  界面并登录到内嵌服务，再关掉、卸载，全部通过才会发布。
- **桌面应用只支持 macOS 和 Windows** —— 从没真正运行过的 Linux 桌面构建已移除。Linux 上请使用
  CLI，网页界面用 `dvalincode serve`。
- **CLI 压缩包只包含 CLI** —— 去掉了 `start.sh` 和 `start.bat`；网页 GUI 用 `dvalincode serve` 启动。
- **每个产品一份指南** —— README 改成入口页，另有 [CLI 指南](cli.md)和桌面应用指南，
  中英文各一份。

---

## ⭐ v0.24.0 新功能 —— 能上网、更多受治理的工具、更精简的 GUI

- **GUI 服务端需要访问令牌** —— `dvalincode serve` 现在会拒绝不带令牌的 `/api` 和
  `/ws` 请求，令牌在每次启动时生成；桌面应用的内嵌服务端从下一个版本起也一样。
  打印出的启动链接带着令牌，页面会把它换成 HttpOnly cookie；脚本用
  `Authorization: Bearer`。设置 `DVALINCODE_SERVER_TOKEN` 可在重启后沿用同一个令牌。
  不带令牌的链接会打开解锁页。
- **更精简的 GUI** —— Web GUI（以及下一个版本的桌面应用）所有工作区共用一个侧栏：
  New chat（⌘N）、Chat / Code / Dvalin 切换（Home 改名为 Chat）、按项目分组的最近
  会话，以及底部的 Settings。Ask 和 Collaborate 移进了输入框的模式菜单。不起作用的
  控件，比如"强度"选择和侧栏提示词模板，已经去掉。输入法还在选字时按回车不再误发送，
  电脑睡眠唤醒后连接会自动恢复，浅色主题下代码也清晰可读。
- **Agent 可以搜索和阅读网页** —— `web_search` 使用 Tavily、Brave Search 或你自己的
  SearXNG；`web_fetch` 把公开网页读成文本，每轮首次访问某个站点时请求批准，并拒绝
  私有、回环和元数据地址。两者都遵守策略的 `network` 级别，审计只记录来源。
- **更多受治理的工具** —— 只读 Git 历史（`git_log`、`git_show`、`git_blame`）、正则
  搜索、按范围读取、批量 `edit_file`、多文件 `apply_patch`、`update_plan` 任务清单、
  结构化的 `ask_user` 提问，以及 GUI 里的图片附件。它们和其他工具一样，经过同一套
  策略与审批检查。
- **密钥不进模型** —— 工具输出发给模型前会过滤可识别的凭据格式；`write_file`、
  `edit_file` 和 `apply_patch` 拒绝把脱敏占位符写回去覆盖真实密钥。
- **预算与回滚** —— 策略可以用 `maxCostUsd` 限制模型花费。`dvalincode run --checkpoint`
  会给覆盖范围内的文件做快照，无头运行无论成功还是失败，都能用
  `dvalincode rollback <run-id>` 恢复。
- **更严格的无头运行** —— 整个运行使用同一份策略快照；无人值守的运行若无法应用已配置
  的策略会直接拒绝；恢复的会话只能回到原来的工作区。`stream-json` 的使用方请改读
  `tool_call.inputSummary`，不再是 `tool_call.input`。
- **发布清单** —— 每个版本现在都附带 CLI 和 Web bundle 的 CycloneDX SBOM。

---

## ⭐ v0.23.0 新功能 —— 把 Dvalin 接进你已经在用的 agent

- **`dvalin agents` 找出本机的 coding agent** —— Claude Code、Codex、Cursor、
  VS Code、Gemini CLI 和 OpenCode，以及 Dvalin 已经接在了哪里。它只看不动：看
  `PATH` 上的命令、agent 创建的目录或 macOS 应用，不运行也不写入任何东西。
- **`dvalin agents connect` 一键接入** —— 为还没有 Dvalin 的 agent 列出 MCP 接入
  计划，加 `--yes` 才写入，写入逻辑和 `mcp-install` 相同。`mcp-install` 现在也支持
  Codex（通过 `codex mcp add`）、Gemini CLI 和 OpenCode。[编辑器与 MCP →](../../integrations/mcp/)
- **支持 CC Switch** —— `dvalin agents connect cc-switch` 通过 CC Switch 自己的导入
  链接把 Dvalin 交给它，再由它同步进所管理的每个 agent。`provider set cc-switch`
  现在指向 CC Switch 的本地路由 `127.0.0.1:15721`；原来的 3456 其实是
  claude-code-router 的端口。
- **导入 Codex Security 扫描结果** —— `dvalin import` 读取密封的 Codex Security
  扫描目录（校验 manifest、哈希和覆盖范围）或 SARIF 交接文件，转成 remediation
  case；同时提供可移植的 Codex 安全 skill 和仓库内插件 marketplace。
  [Codex Security 互操作 →](../../integrations/codex-security/)
- **MCP 客户端一连上就知道流程** —— server 在初始化时告诉 agent：先扫描未提交的
  改动，把零发现当作干净之前先确认覆盖范围，再查看单条发现并请求独立验证。
- **失败的回合不再丢工作** —— 中途失败的回合会保存已完成的部分，会话可以接着
  继续；审计日志也会记录它的迭代次数和 token。

---

## ⭐ v0.14.0 新功能 —— Dvalin 安全工程

- **Home 合并 Chat 与 Cowork** —— Home 统一提供只读 Ask 与审批式 Collaborate，
  保持同一个项目和对话上下文。
- **Code 回归专注开发** —— 旧 Security 与 Routines 面板已移除，侧栏只服务项目与
  自主实现工作流。
- **Dvalin 成为一等工作区** —— 编排内置扫描器、Semgrep CE、Trivy、OSV-Scanner；
  导入 SARIF；评分并分诊发现项；持久化 remediation case；创建隔离修复 worktree。
- **从证据到 Draft PR 的闭环** —— 选中的发现项可启动带源码证据的 Agent 修复，
  运行测试、类型检查、构建与复扫，审查 diff 后再显式发布 Draft PR，永不自动合并。
- **Agent loop 更早收敛、成本更低** —— 编辑前调查、停滞检测、统一工具输出上限、
  append-only prompt 缓存，以及 provider cache hit/miss 统计均已落地。

---

## ⭐ v0.12.4 新功能 —— 做完再停

- **过程性的叙述不再结束任务** —— 像「让我检查一下这个文件」这样的回复会被识别为还没做完
  的工作，Agent 会立刻接着执行它承诺的动作，而不是把它当成最终回答。
- **被截断的回复会自动恢复** —— 保留 Provider 的 finish reason，因 token 上限被截断的输出
  会触发下一次模型调用。
- **正常的编码回合有空间做完** —— 每回合的动作上限从日常的 15 次停止点，改为 100 次的紧急
  保护；更严格的组织策略限制仍然优先。
- **完成要明确** —— Code 模式被要求只在请求的工作和针对性验证都完成之后，才返回不带工具
  调用的回答。

---

## ⭐ v0.12.3 新功能 —— 长时间 Code 模式更可靠

- **长编程任务持续执行** —— Code 模式现在会在工具循环执行过程中动态压缩上下文，
  Token 估算覆盖完整 provider 请求，并将默认迭代检查点从 10 提升到 40。
- **中断后可以续接** —— 回合被中断或连接关闭时，会保存已经完成的工具状态；后续发送
  `continue` 即可从工作区的真实进度继续。
- **Agent 活动清晰而安静** —— 运行中的 session 会在侧栏显示 loading 状态；每次回复
  显示工作耗时，点击即可查看 Action 时间线，原始 Tool Call 默认保持折叠。
- **Code 模式支持 GitHub 工作流** —— 具备网络感知的 `git` 与 GitHub CLI（`gh`）
  操作现在可通过受控 shell 审批路径执行 pull、push、创建 PR，以及 Actions / 仓库命令。
- **更安全的发布流程** —— package 与 CLI 版本保持同步，`prepublishOnly` 会在发布前运行
  构建、类型检查和完整测试。
- **简单需求保持简单** —— Action 预算现在对整轮生效，不再每次模型迭代重置；Code 模式
  会优先选择最短直接路径，并在针对性验证通过后停止。

---

## ⭐ v0.12.2 新功能 —— 🖥️ 桌面应用里程碑：开箱即用

- **🖥️ 原生桌面应用在 macOS 上开箱即用** —— `DvalinCode.app` 现在能真正打开
  一个原生 Dock 窗口（WKWebView，非 Electron），驱动内嵌引擎。修复了此前所有
  桌面构建都存在的两个线程问题：阻塞式 webview 循环不再饿死内嵌服务器（空白
  窗口），webview 按 macOS 要求跑在主线程（否则窗口根本不出现）—— 服务器改由
  同一二进制的子进程承载。
- **📦 一行安装命令即装桌面应用** —— macOS 上 `curl … install.sh | bash`
  现在会把带 DvalinCode 图标的 `DvalinCode.app` 装进 `/Applications`，
  CLI 装完即可从启动台直接打开桌面窗口。`DVALINCODE_NO_APP=1` 可跳过，
  `DVALINCODE_GUI_VERSION` 可固定版本。
- **✅ macOS 桌面版不再是"实验性"** —— 窗口与内嵌服务器均已验证可用；
  Windows 与 Linux 桌面构建为交叉编译，仍属预览。

<details>
<summary>v0.9.0 —— 🛡️ 安全修复闭环 · Skills · CodeQL 加固</summary>

- **🛡️ 安全修复闭环** —— 支持运行内置本地扫描，或导入 CodeQL、GitHub
  Code Scanning、Semgrep 及兼容扫描器的 SARIF；发现项会转成本地修复 case，
  并带有源码上下文、验证说明和隔离 worktree 修复任务。
- **📚 Skills** —— 支持上传、下载、查看和复用本地 skill bundle。DvalinCode
  内置 secure-code-scan 与 secure-code-remediation skills，并提供 agent tools
  用于列出 skill、读取说明、扫描、列出修复 case、准备修复 worktree。
- **🔐 CodeQL 路径加固** —— workspace、remediation、skill 相关的用户可控路径
  现在都经过显式 root-containment 校验，并新增路径遍历与 skill 导入边界回归测试。
- **🎨 应用图标** —— Web bundle 与桌面构建输入现在包含暗色和亮色主题应用图标。

</details>

<details>
<summary>v0.8.0 —— 🔒 治理：可控 · 透明 · 可审计</summary>

- **🔒 组织级策略** —— 一个 `dvalin.policy.json` 让*公司*、而非开发者来约束 Agent：允许哪些模式、shell 命令、文件路径、工具与模型。两层(机器级 `~/.dvalincode/policy.json` + 仓库级)按**收窄**解析 —— 仓库策略只能让机器策略更严、永不放宽。没有策略文件时,行为与之前完全一致。在唯一关卡强制执行;每次拦截都是行内 `⛔ Blocked by policy` 加一条 `policy_violation` 审计事件。[策略参考 →](../POLICY-REFERENCE.md)
- **🔎 `dvalincode trust`** —— 一条命令打印本机的实时安全态势:生效策略 + 来源哈希、审计状态、运行时、依赖 —— 让审批人直接核验 Agent 能做什么、不能做什么,而不是听口头承诺。`--json` 供工具消费。
- **🧾 策略感知的审计** —— 每次运行都在 `run_start` 记录所遵循策略的哈希(以及哪些文件参与),让防篡改日志能证明*当时生效的是哪套规则*。
- **📐 可审批性方案** —— 这条主线记录在 `docs/APPROVABILITY-PLAN.md`:让 DvalinCode 能被任何公司轻松批准 —— 可控、透明、可审计。

</details>

<details>
<summary>v0.7.0 —— 🧪 桌面应用（beta）</summary>

- **🧠 记忆与全量数据导出 / 导入** —— 升级后的本地记忆机制,连同所有 Session、配置、Profile、审计日志,现在都能打包成一个文件并在另一台机器上还原。一步迁移整套环境:`dvalincode export` / `dvalincode import`,或 GUI 设置面板里的 **Export / Import** 按钮。
- **📝 任意 AI 交互都能下载为 Markdown** —— 每段对话都能存成干净的 Markdown 记录(用户消息、助手回复、工具调用 + 结果、决策,全部内联)。用侧栏里每个 Session 的下载图标、`dvalincode session md <id>`,或 `GET /api/sessions/:id/markdown`。
- **🖥️ 原生桌面应用** —— 一个真正的应用窗口（不是浏览器标签页），跑在同一套内核之上：macOS 的 `DvalinCode.app`，外加 Windows / Linux 版本。基于 [webview-bun](https://github.com/tr1ckydev/webview-bun)，使用系统原生 webview（WKWebView / WebView2 / WebKitGTK）—— 不用 Electron，仍是小巧自包含的二进制。
- **🧩 第三个前端，同一内核** —— 桌面应用、终端 UI、Web GUI 都驱动同一套共享回合执行器。现有的 `dvalincode` 二进制现在纯粹定位为 **CLI**（终端 + `serve`）。
- **状态：** 桌面二进制目前**实验性 / 未验证** —— 请从最新的 **pre-release** 下载，并反馈窗口在你系统上的表现。

</details>

<details>
<summary>v0.6.0 —— 终端代理 · <code>serve</code> · 共享回合执行器</summary>

- **🖥️ 终端代理** —— 直接运行 `dvalincode` 进入交互式终端编码代理（Claude Code 风格）：流式输出、行内 `[y/N]` 写入审批 + 红绿 diff、`/mode` · `/clear` · `/git` · `/plan` · `/compact` · `/undo` · `/help`、Ctrl-C 中断，以及首次启动的引导式 Provider 配置。默认只读 **Chat**，可随时切换。
- **🌐 `dvalincode serve`** —— Web GUI 现在收归于一个命令，因此*同一个*二进制即可无头部署在服务器上：`dvalincode serve --host 0.0.0.0 --no-open`。
- **🧩 一套内核，两个前端** —— 终端 UI 与 Web GUI 共同驱动一个传输无关的共享回合执行器（`src/agent/session.ts`），始终保持功能对齐。

</details>

<details>
<summary>v0.5.0 —— 安全级审计日志 · Run Report · 主题切换</summary>

- **🛡️ 安全级审计日志** —— 每次 Cowork/Code 运行都向 `~/.dvalincode/audit/` 写入防篡改、哈希链式的 JSONL 日志（`run_start`、每次 `tool_call` / `file_*` / `shell_exec` / `approval`、`run_end`）。哈希链让任何事后修改都可被检测。本地编码 Agent 中尚无可验证的行为日志。[格式与威胁模型 →](../AUDIT-TRAIL.md)
- **📋 Run Report + `dvalincode report` 命令** —— 每次运行的 Markdown 摘要（读取/变更的文件、执行的命令、决策、测试结果），在 GUI 中以可折叠卡片呈现，也可在命令行查看：
  ```sh
  dvalincode report --last           # 渲染最近一次运行
  dvalincode report <run-id> --format json
  dvalincode report verify <run-id>  # ✓ 链条完好 / ✗ 在第 N 条断裂
  ```
- **🎨 主题切换** —— 在设置中选择 **暗色 / 浅色 / 跟随系统**。`跟随系统` 会实时跟随操作系统主题；选择会持久保存。

</details>

<details>
<summary>v0.4.0 —— <code>/compact</code> · <code>dvalin.json</code> 团队 playbook · 自包含二进制</summary>

- **`/compact`** —— 基于 LLM 的上下文压缩：把对话历史替换为五段式结构化摘要（目标 / 已完成 / 决策 / 当前状态 / 待办）。聊天线程中的分隔条会显示 Token 缩减量（如 `8,412 → 1,203 tokens −85%`）。
- **`dvalin.json` 团队 playbook** —— 把一组共享的自动化提示提交到仓库。侧栏自动加载，让队友无需任何手动配置即可运行相同的一键 Routine。导出按钮一键把你的个人 Routine 转换为 `dvalin.json`。
- **自包含二进制** —— 每平台单个 ~25 MB 可执行程序；无需 Node、Python、Docker。启动后自动打开浏览器。用 `bun --compile` 构建，Web UI 与服务端二进制打包在一起。

</details>

<details>
<summary>v0.3.0 —— 模式感知侧边栏 · 一行安装脚本 · 多 Profile LLM 配置</summary>

- **模式感知的侧边栏** —— Chat 显示快速提示 **Templates**，Cowork 显示 **Projects** 文件夹树，Code 显示自定义 **Routines**（一键命令如 "Run tests" / "Git status" / "Type check"）。可在侧栏中添加自己的 Routine，保存在 `localStorage`。
- **一行安装脚本** —— `curl … | bash` 自动检测系统和架构，将二进制放入 `~/.dvalincode/`，自动配置 `PATH`，无需任何包管理器依赖。
- **多 Profile LLM 配置** —— 保存命名的 (provider, model, API key) 组合，侧栏一键切换；顶栏实时显示当前 session 费用，随时横向对比不同 Provider。

</details>
