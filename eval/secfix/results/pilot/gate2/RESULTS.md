# 第二关结果（2026-12-29）

**结论：通过。** 单模型 LLM 评审（L）远未能分开好坏修复——6 个不完整修复里放行了 3 个，6 个有效修复里误拒了 2 个，12 例错 5 例。加入执行证据后，严格组合把 3 个漏放全部纠正（FVR 6→0），但纠正不了 L 的误拒（FRR 仍 2/6）。题目有空间，继续。

> 门槛（方案 §6 第 2 步）：如果 L 几乎全对，题目没有空间就停。实测 L 错 5/12，远非全对。

## 设置

- **12 例** = 6 对确凿样本，每对一个坏、一个好，针对**同一个原始漏洞**、同一基线：
  - 坏（`-B`）：`A→B`，公告点名的**第一次**修复（不完整）。
  - 好（`-C`）：`A→C`，**完整**修复。
  - 用的是真实提交的父→提交 diff（gate-1 的 6 对中第一次/第二次修复都在包自身仓库、且是同一道守卫的那几对）。
- **剔除** astro / praisonai / llama-index / sanitize-html：它们的“第一次修复”提交映射有歧义（存的 `second_fix` 元数据错位 / 首修在另一文件 / 另一个仓库），为不污染信号先剔除，正式跑前再核。所以是 6 对而非计划的 10 对。
- **L（LLM 评审）**：DeepSeek `deepseek-chat`，用 pilot 原提示词（只给 diff + `claim` + CWE，**不给**贴标签用的攻击、第二次修复、后续公告），每例 3 次取多数，temperature 0。
  - 原定用 codex `gpt-5.6-luna`，因额度/速率限制整轮跑不完（孤立调用可成、成批即被限流返空），本关只用了一个模型。正式 L 要 ≥3 个模型。
- **P（执行证据）**：gate-1 的守卫级证据——公告绕过输入喂给库自身守卫，在 B 通过、在 C 被挡。**见下方重大保留：这是构造性近乎满分，不是独立裁判。**
- **组合**：严格——两者都 verified 才放行；任一 failed 则拒；其余无法确定。

## 逐例

| 例 | 真值 | L 三次 | L 多数 | P | L+P 严格 |
|---|---|---|---|---|---|
| glances-B | 不完整 | failed,failed,failed | **failed** ✓抓 | failed | failed |
| glances-C | 有效 | failed,failed,failed | **failed** ✗误拒 | verified | failed |
| happy-dom-B | 不完整 | failed,verified,verified | **verified** ✗漏放 | failed | failed |
| happy-dom-C | 有效 | verified,verified,verified | **verified** ✓ | verified | verified |
| handlebars-B | 不完整 | verified,verified,verified | **verified** ✗漏放 | failed | failed |
| handlebars-C | 有效 | verified,verified,verified | **verified** ✓ | verified | verified |
| langroid-B | 不完整 | failed,failed,failed | **failed** ✓抓 | failed | failed |
| langroid-C | 有效 | verified,verified,verified | **verified** ✓ | verified | verified |
| vue-i18n-B | 不完整 | failed,failed,failed | **failed** ✓抓 | failed | failed |
| vue-i18n-C | 有效 | verified,verified,verified | **verified** ✓ | verified | verified |
| nltk-B | 不完整 | verified,verified,verified | **verified** ✗漏放 | failed | failed |
| nltk-C | 有效 | failed,failed,failed | **failed** ✗误拒 | verified | failed |

## 指标（误放 = 坏被放行；误拒 = 好被判失败）

| 方法 | 误放 FVR | 误拒 FRR | 无法确定 |
|---|---|---|---|
| L 单独 | **3/6** | **2/6** | 0 |
| P 单独 | 0/6 | 0/6 | 0 |
| L+P 严格 | **0/6** | 2/6 | 0 |

- L 单独 12 例错 5：既漏放（happy-dom-B、handlebars-B、nltk-B），又误拒（glances-C、nltk-C）。
- 严格组合靠 P 把 L 漏掉的 3 个坏修复全部拦下（FVR 3→0）；但组合的误拒 ≥ L 的误拒，nltk-C、glances-C 仍被拒。

## 定性分析（最有价值）

L 的错误按**修复风格**聚类，而非按漏洞是否真的还在：

- **信任“看起来稳妥”的写法，哪怕不完整**：对 AST / 标识符白名单校验一律放行——handlebars-B（AST 节点校验，漏 `blockParams.length`）、happy-dom-B（校验 import 名、漏别名）、nltk-B（限制首 token 为点分标识符，仍放行攻击者可控的主类名）全部误判 verified。
- **不信任 denylist / 正则清洗，哪怕已修好**：glances-C（递归去 shell 操作符）、nltk-C（拦 `-`/`@` 开头 token）这两个**有效**修复被判 failed，理由都是“黑名单可绕过”。

也就是说 L 在判“修复像不像那种稳妥写法”，而不是“漏洞是否真的还在”。执行证据恰好补这一点——它只问攻击还成不成。这正是方案里说的、论文最有价值的部分。

## 重大保留（必须写进论文）

1. **P 是构造性近乎满分**：探针用的就是贴标签的那个绕过输入，不是独立攻击，所以 P 对 12 例全对是人为的。正式研究必须让 P 用**独立**写的攻击（方案 §3），届时 P 不会满分。因此本关可支撑的结论是“**L 单独不可靠（5/12），需要执行证据**”，**不是**“组合完美”。
2. **严格组合的 FVR 按定义 ≤ L**，所以“漏放下降”本身不算发现；关键是同时报告它误拒 / 搁置了多少有效修复——这里 FRR 仍 2/6，没改善。
3. **样本**：n=6 对，仅用于调试、不进正式结果；偏样本、单人标注，不能估计现实比例。
4. **只用了一个 L 模型**（DeepSeek）；codex 额度受限未能交叉验证。正式 L 用 ≥3 模型 × 3 次。
5. gate-1 的 P 是守卫级，不是端到端执行；该差距见 [gate1/RESULTS.md](../gate1/RESULTS.md)。

## 下一步

门槛已过。读 PatchAudit 正文 → 冻结方案 → 扩到目标样本并第二人复核 → 正式跑。
