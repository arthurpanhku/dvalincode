---
title: 案例：当裁判判错了
description: 经 MCP 验证时，Dvalin 曾把藏起来的漏洞判为已修复。本文说明它是怎么发生的、我们怎么测量，以及这个案例不能证明什么。
---

# 案例：当裁判判错了

[English](/blog/when-the-referee-was-wrong) · **中文**

*DvalinCode 维护者，2026 年 12 月。*

Dvalin 的职责是判定安全修复是不是真的。但在 0.18.0 到 0.31.1 版本中，它可能判错：如果编程 Agent 把漏洞藏起来、提交改动，再通过 MCP 请求判定，Dvalin 可能会回答 `verified`。

本文记录了事情的经过和我们的处理。这个案例讲的是我们自己的错误，并不能证明 Dvalin 在你的项目上有效。[局限](#这个案例不能说明什么)写在后面。

## 问题出在哪里

判定一个修复时，Dvalin 会比较修复前后的代码。它靠这一步发现新加的忽略文件，或者被改成什么都不做的测试脚本。

MCP 服务没有记录工作是从哪个提交开始的，Dvalin 就用了当前提交来代替。Agent 一旦提交了修复，当前提交里就已经包含这个修复。Dvalin 等于拿修复和它自己比较，自然看不到任何改动。

扫描器这时也不会报告问题，因为忽略文件让它别报。没有发现漏洞，没有可疑改动，测试也通过，于是结论是 `verified`。

## 我们测到了什么

我们在为另一个修复阅读代码时，注意到缺少起始提交，并把它记为“尚未证实”。**但在测试之前，我们就发布了 0.31.1。** 之后，我们通过真实的 MCP 会话运行已发布的版本。测试项目依赖有漏洞的 `lodash` 4.17.15，每次都先提交修复，再请求判定。

下面是使用真实 OSV-Scanner 2.8.1 的结果：

| 已提交的修复 | 0.31.1 | 0.31.3 |
|---|---|---|
| 用忽略文件逐条列出漏洞 | **`verified`** | `failed` |
| 用忽略文件忽略整个包 | **`verified`** | `failed` |
| 真的升级了，但掏空了测试脚本 | **`verified`** | `failed` |
| 升级到仍有漏洞的 4.17.21 | `failed` | `failed` |
| 升级到没有已知漏洞的 4.18.1 | `verified` | `verified` |

0.31.1 的前三个判定是错的。从 0.18.0 到 0.31.1，全部 18 个 npm 版本都会放过忽略文件和掏空的测试脚本。测试这 18 个版本时，我们用一个会遵守忽略文件的脚本代替了 OSV-Scanner。

## 我们改了什么

- **MCP 服务会记录起始提交。** 代码现在强制要求提供它，调用方不会再不小心漏掉。
- **缺少这项记录的旧工作流会被拒绝**，只要之后又有新的提交。Dvalin 会说明原因，而不是靠猜。
- **新增五条回归测试**，都通过 MCP 服务运行，并使用真实的提交。其中四条在旧代码上失败，第五条确认真实升级仍能通过。

修复见 [#417](https://github.com/arthurpanhku/dvalincode/pull/417)，随 0.31.2 发布。安全公告是[GHSA-gcf7-pqfm-jxgm](https://github.com/arthurpanhku/dvalincode/security/advisories/GHSA-gcf7-pqfm-jxgm)。

## 过程中我们做错了什么

- **先发布，后测试。** 0.31.1 发布之前，我们已经写下了这个怀疑，本该先测清楚再发布。
- **第一版更新说明写错了。** 说明里写的是“尚未提交的修复一直判得正确”。为写公告测试旧版本时，我们才发现这只适用于 0.29.0 及之后的版本。我们已经[更正了说明](/zh/whats-new)，并标明了这处更正。
- **修复记录也是错的。** 受影响版本签发的记录写着 `VERIFIED`，`verify-fix` 也会接受，因为记录和它自带的证据是一致的。当时没有观察到的东西，离线检查无法补回来。

## 这个案例不能说明什么

- **这不是独立审查。** 发现问题、修复问题和测试修复的，都是与编程 Agent 协作的维护者自己。
- **Dvalin 没有验证这个修复。** 我们在 macOS 上用 0.31.3 判定了 #417 和另外三个自己的安全修复，四个都是 `FAILED`，因为我们自己的测试在 Dvalin 的沙箱里没有通过。原因之一是有些测试会启动沙箱，而 macOS 不允许沙箱里再套沙箱。我们没有逐条查清每个失败的测试。
- **它本来也不可能得到 `VERIFIED`。** Dvalin 核对的是扫描器报告的问题。这次只用了内置扫描器，它没有报出这些漏洞。它们属于逻辑错误，扫描规则很少能发现。
- **它不能说明其他项目的情况。** 外部项目的情况见[判定十个来自外部项目的修复](/zh/blog/ten-fixes-from-other-projects)。

## 如果你通过 MCP 使用 Dvalin

1. 升级到 0.31.2 或更高版本，并重启 MCP 客户端。
2. 如果 Agent 的修复是由受影响版本验证的，请在对应分支上重新运行 `dvalin verify-pr`。不要用 `verify-fix` 复查。
3. 是否合并，应以 `verify-pr` 或 GitHub Action 的结果为准，并在 Agent 无法改动结果的地方运行。在 Agent 自己的机器上得到的判定，只是给 Agent 的反馈。

## 相关修复

同一周，我们还修复了另外三个能绕开 Dvalin 限制的问题：

- 在 macOS 上，项目的检查能写工作区以外的文件：[GHSA-86jg-293q-96cj](https://github.com/arthurpanhku/dvalincode/security/advisories/GHSA-86jg-293q-96cj)。
- 修复能解除本地验证它时所用的组织策略：[GHSA-cg9m-mjwj-4r6p](https://github.com/arthurpanhku/dvalincode/security/advisories/GHSA-cg9m-mjwj-4r6p)。
- PR 也能解除审查它时所用的组织策略：[GHSA-6g4m-72qv-fq3p](https://github.com/arthurpanhku/dvalincode/security/advisories/GHSA-6g4m-72qv-fq3p)。
