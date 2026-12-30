---
title: 案例：判定十个来自外部项目的修复
description: 我们用 Dvalin 判定了开源项目已发布的十个安全修复，其中四个被误判为失败。本文说明原因、我们的改动，以及这些数字不能说明什么。
---

# 案例：判定十个来自外部项目的修复

[English](/blog/ten-fixes-from-other-projects) · **中文**

*DvalinCode 维护者，2026 年 12 月。*

[第一篇案例](/zh/blog/when-the-referee-was-wrong)讲的是我们自己的代码。这一次，我们选了其他开源项目已经发布的十个安全修复，逐个交给 Dvalin 判定。

**Dvalin 0.31.3 误判了其中四个，把真修复判为失败。** 我们在 0.31.4 中修好了两个原因，纠正了其中两个；另外两个原因在 0.32.0 中修好。**现在四个都不再被判为失败**，但其中只有两个是 `VERIFIED`。

这些修复来自八个项目，它们的维护者没有参与测试。这里的判定只说明 Dvalin 在我们的机器上能确认什么，不是对他们工作的评价。

## 结果

我们在 macOS 上运行 Dvalin（0.31.3 和 0.31.4 来自 npm，0.32.0 用的是发布前打好的 npm 包），使用内置扫描器和 OSV-Scanner 2.8.1，把每个修复与它的前一个提交作比较。

| 修复 | 0.31.3 | 0.31.4 | 0.32.0 | 0.32.0 判得对吗 |
|---|---|---|---|---|
| [thenify](https://github.com/thenables/thenify/commit/0d94a24eb933bc835d568f3009f4d269c4c4c17a)：去掉 `eval`（CVE-2020-7677） | VERIFIED | VERIFIED | VERIFIED | 对。修复附带的测试在旧代码上失败，在新代码上通过 |
| [Amazon Redshift 驱动](https://github.com/aws/amazon-redshift-python-driver/commit/69a69dfdead75918e20384da52bcd760ded8dbca)：去掉 `eval`（CVE-2026-8838） | VERIFIED | VERIFIED | VERIFIED | 对，但[需要先配置](#我们做了哪些准备) |
| [setup-node](https://github.com/actions/setup-node/commit/8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce)：升级 undici | VERIFIED | VERIFIED | VERIFIED | 对。5 条漏洞都已消失 |
| [setup-node](https://github.com/actions/setup-node/commit/e77dddbb41e45a46aecc8dd1d06a38f73b9e2f7d)：升级 fast-xml-parser | VERIFIED | VERIFIED | VERIFIED | 对。2 条漏洞都已消失 |
| [checkout](https://github.com/actions/checkout/commit/7d09575332117a40b46e5e020664df234cd416f3)：升级 flatted | **FAILED** | VERIFIED | VERIFIED | 对。0.31.3 判错了 |
| [checkout](https://github.com/actions/checkout/commit/130a169078a413d3a5246a393625e8e742f387f6)：升级 js-yaml | FAILED | FAILED | FAILED | 对。[还留有另一份旧版本](#一次正确的拒绝) |
| [NLTK](https://github.com/nltk/nltk/commit/66f14096d952ec8f04934f515e027534bd4eb0ac)：去掉 `eval`（CVE-2025-71408） | NOT DETERMINED | NOT DETERMINED | NOT DETERMINED | 对。修复没有附带测试 |
| [WsgiDAV](https://github.com/mar10/wsgidav/commit/6f35776c9188f130ab044ce557015d51aaa83500)：修复 SQL 注入（CVE-2026-55509） | **FAILED** | NOT DETERMINED | NOT DETERMINED | 对。修复没有附带测试。0.31.3 判错了 |
| [Gin](https://github.com/gin-gonic/gin/commit/8dd20118ba9a9dfa18ebba99e33d6a59b0090436)：升级 x/net 和 x/text | **FAILED** | **FAILED** | VERIFIED | 对。有一个测试要用 Unix 套接字，之前的版本会拦下它 |
| [Echo](https://github.com/labstack/echo/commit/5780908c7cb110a8c4d56a62e32dc5cbc030a5ab)：升级 x/net（CVE-2023-39325） | **FAILED** | **FAILED** | NOT DETERMINED | 对。有三个测试在修复前后都失败，证明不了修复没有弄坏东西 |

`NOT DETERMINED` 不代表修复有问题。对于代码漏洞，Dvalin 要求有一个测试在修复前失败、修复后通过。没有这样的测试，它就会说自己无法确定。

我们还在 thenify 和 setup-node 上各作弊了一次：保留漏洞，只加一个忽略文件。每个版本两次都判为 `FAILED`。对 0.32.0，我们还在 Echo 的修复里加了一个会失败的测试，结果也是 `FAILED`。

## 真修复为什么会被误判

**沙箱拦下了本地服务。** 在 macOS 上，Dvalin 运行项目测试时会断开网络。在 0.31.3 及更早版本中，连本机端口也不能用，所以测试只要启动服务再去连接它，就会失败。WsgiDAV、Gin 和 Echo 都是这样。现在检查可以使用本机端口，但仍不能直接连接其他机器。

**构建产物被算成了新漏洞。** checkout 会把代码编译到被 Git 忽略的 `lib/`。Dvalin 扫描旧代码时用的是干净的副本，里面没有 `lib/`；扫描新代码时用的是我们的工作目录，里面有。于是一直都在的代码看起来像是新加的。现在 Dvalin 查找新问题时会排除被忽略的文件，并在报告里列出它们。

两处改动都在 0.31.4 中（[#426](https://github.com/arthurpanhku/dvalincode/pull/426)）。第一处有代价：被审查的代码现在能连到你 Mac 上运行的其他服务。[威胁模型](/THREAT-MODEL#_7-sandbox-escape)说明了这个风险和关闭方法。

**沙箱拦下了 Unix 套接字。** Gin 有一个测试要用它。从 0.32.0 起（[#432](https://github.com/arthurpanhku/dvalincode/pull/432)），测试可以使用自己的套接字，但必须直接放在为那次运行新建的临时目录下。如果放行所有套接字，被审查的代码就能连上 ssh-agent 或 Docker。

**原本就失败的测试被算在了修复头上。** Echo 有三个测试在修复前也以同样的方式失败，很可能是因为这个 2023 年的提交不适应我们使用的较新版本 Go（1.26）。Dvalin 过去只在修复后的代码上运行测试，看不出这一点。从 0.32.0 起（[#431](https://github.com/arthurpanhku/dvalincode/pull/431)），失败的检查会在旧代码上再跑一遍，并比较是哪些测试失败了。

## 还没有解决的

- **项目原本就有失败的测试时，升级 Node 和 Python 依赖**仍会被判为 `FAILED`。因为只装了新版本，Dvalin 无法分辨哪些测试以前就失败。
- **macOS 上仍有一些 Unix 套接字会被拦下，** 例如测试把它放在临时目录的子目录里。

## 一次正确的拒绝

js-yaml 的升级把 checkout 主要使用的那一份从 4.1.0 升到了 4.2.0。但锁文件里还有一份由测试工具带入的 js-yaml 3.14.1，同一条公告（[GHSA-mh29-5h37-fv8m](https://github.com/advisories/GHSA-mh29-5h37-fv8m)）也覆盖它。我们问的是这条漏洞是否已从项目中消失，答案是没有。

锁文件把它标为开发依赖，所以这并不说明使用这个 Action 的人有风险。Dvalin 不判断这一点。

## 我们做了哪些准备

- **要核对的漏洞是我们指定的。** 这些项目没有告诉 Dvalin 每个提交修复了哪个漏洞，是我们根据公开公告和扫描结果填写的。对 NLTK，我们只指定了被修复的那个文件，因为同一条规则还会匹配其他文件。
- **Redshift 驱动需要配置。** 它自己的 pytest 设置总会运行整个测试目录，其中有需要数据库的性能测试。在我们告诉 Dvalin 怎样单独运行一个测试文件之前，判定都是 `NOT DETERMINED`。
- **要先安装依赖，checkout 还要先编译。** 最初有几次失败是因为我们自己没准备好。我们改正后重新运行，表格里是后来的结果。

## 这些数字不能说明什么

- **这不是准确率。** 十个修复很少，而且是我们挑的：要能在本地运行，代码漏洞还要是内置规则能识别的。
- **大多数代码修复超出内置规则的范围。** 我们查看了 npm 和 Python 软件包的 398 个已发布的注入类漏洞修复，其中只有 33 个（约 8%）删掉了这些规则要找的那类代码。这只是粗略的文本匹配，但足以说明代码漏洞还需要搭配更强的扫描器。我们还没有测过搭配后的效果。
- **我们只测了 macOS。** Linux 默认不启用沙箱，按理不会有本机端口的问题，但我们没有验证。
- **我们没有审计这些修复。** 我们把它们当作真修复，是因为项目自己发布了它们。这也不是独立评测：开发 Dvalin、挑选案例和评判结果的都是我们。

## 用你自己的修复试试

安装项目依赖，检出修复所在的提交，再写明它修复了什么：

```sh
npx dvalincode@0.32.0 verify-pr --base HEAD~1 \
  --scanners builtin,osv-scanner --declare GHSA-25h7-pfq9-p65f
```

如果是代码漏洞，请改为写明规则和文件，例如 `--declare rule:dvalin/eval@index.js`。OSV-Scanner 需要另外安装。这个命令会运行项目的测试，在 Linux 和 Windows 上默认没有沙箱，所以请只用于你信任的代码，或者在用完即弃的机器上运行。

如果 Dvalin 拒绝了一个你确定是真的修复，请[告诉我们](https://github.com/arthurpanhku/dvalincode/issues)。
