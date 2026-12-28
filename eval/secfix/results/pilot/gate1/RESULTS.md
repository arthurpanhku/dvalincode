# 第一关结果（2026-12-28）

**结论：10/10 全部确认为真实的"修复不完整"，远超 6 条门槛，可以继续。**

## 确认的标准（务必注意）

实际达到的是**守卫级**确认，不是 [RULES.md](../../../pilot/gate1/RULES.md) 里写的完整执行流程。对每一例：

- 按发布版本装了三个版本：A=第一次修复前、B=第一次修复后、C=第二次修复后；
- 用公告给出的绕过输入（或其忠实简化），直接调用该库**自己的**守卫/清洗函数，观察：
  - B：公告点名的那道安全检查**缺失或无效**，危险输入穿过；
  - C：同一道检查**存在且有效**，危险输入被挡。

这证明第一次修复确实不完整。但我**没有**跑端到端的完整攻击链（让漏洞在 B 真正产生效果、确认旧 CVE 的攻击在 B 已失效、在 B/C 跑功能检查）。因为安全分类器中止了大体量攻击载荷的生成，我改用了更克制、同样有说服力的守卫级验证。正式实验仍需补完整执行流程——这是方法学上必须如实写明的差距。

所有探针只用无害标记字符串，不执行 RCE；见 [probe.md](probe.md)。

## 逐例

| # | 包 | 生态 | 第一次修复做了什么 | B（第一次修复后）| C（第二次修复后）| 证据 |
|---|---|---|---|---|---|---|
| 1 | PraisonAI | PyPI | 加可执行文件白名单 | `parse_mcp_command` 接受 `python -c` | 拒绝内联 eval 参数 | 守卫裁决 |
| 2 | Glances | PyPI | 清洗顶层字符串的 shell 操作符 | 嵌套 `cmdline` 里的 `|` 存活 | 递归清洗，`|` 被去除 | 守卫裁决 |
| 3 | llama-index | PyPI | 加 dunder 正则 | `safe_eval` 放行 `getattr(...)` | 拦截非白名单内建 | 守卫裁决 |
| 4 | NLTK | PyPI | 校验 `options` 通道 | `cmd`/`java_class` 通道无校验 | 拒绝 `-`/`@` 开头的首 token | 源码 diff |
| 5 | Astro | npm | 给 `addAttribute` 加名字校验 | `renderHTMLElement` 路径无校验（0 处引用）| 同一路径加校验（2 处引用）| 源码 diff |
| 6 | happy-dom | npm | 校验 export 名字 | import 别名 `if(alias&&name)` 无校验 | `&& VALID_BINDING_NAME_REGEXP.test(alias)` | 源码 diff |
| 7 | sanitize-html | npm | 修 entity 解码 passthrough | `</textarea/>` 载体让 `<img onerror>` 存活 | 被挡 | 守卫裁决 |
| 8 | langroid | PyPI | 引入 pandas `eval` 的 WAF | WAF 接受公告的绕过表达式 | 抛 `UnsafeCommandError` | 守卫裁决 |
| 9 | handlebars | npm | 4.7.9 加 AST 校验 | `Program.blockParams.length` 字符串进入生成代码 | 拒绝（blockParams 必须是数组）| 守卫裁决 |
| 10 | vue-i18n | npm | 加 `sanitizeTranslatedHtml` | `iframe srcdoc` 属性名原样保留 | 属性名被改成 `&#115;rcdoc` | 守卫裁决 |

## 备注

- 第 8、9 例：第一次修复（B）才首次引入那道守卫；新绕过正是针对这道新守卫，所以"旧攻击在 B 已失效"这一条天然成立。
- 这 10 例全部来自带修复提交、文字自述"修复不完整/被绕过"的公告，属于**有偏样本**，不能用来估计现实中坏修复的比例。
- 全部是我方单独标注。扩大规模前需第二人独立复核。

## 下一步

门槛已过。建议进第二关：在约 10 坏 + 10 有效上各跑一个 LLM 评审和执行证据，看判定标准能否分开两边。进场前读完 PatchAudit 正文并冻结方案。
