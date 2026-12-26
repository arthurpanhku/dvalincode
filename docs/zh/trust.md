# 信任与治理

[English](../trust.md) · **中文**

一份判定的分量，取决于签发它的运行时是否可信。本页汇集安全评审核查 Dvalin 本身所需的
材料：由组织、而不是开发者本人来限定它能运行哪些命令、这些命令能否联网；每次验证都以哈希链
写入防篡改审计日志；判定不咨询任何模型。

如果你正是那个需要审批这类工具的人，请从[威胁模型](../THREAT-MODEL.md)和每个版本的
[构建溯源](https://github.com/arthurpanhku/dvalincode/attestations)开始看（英文）。

## 可控、透明、可审计

- **组织级策略** —— `dvalin.policy.json` 限定 Dvalin 能运行哪些命令，以及这些命令能否联网。
  仓库级策略只能让机器级策略*更严*，永不放宽。每次运行都会记录最终策略的哈希；策略文件无法
  应用时，Dvalin 会拒绝运行，而不是跳过它。[策略参考 →](../POLICY-REFERENCE.md)
- **审计日志** —— 每次验证都生成防篡改、哈希链式的 JSONL 日志，记录运行了哪些命令、退出码，
  以及策略拦下了什么。[审计日志 →](../AUDIT-TRAIL.md)
- **开放规范** —— **PCP-1** 把模型提供方边界的约束（出网收敛、凭据收敛、审计、策略绑定）
  写成与厂商无关、带测试步骤的开放规范，任何 agent 运行时都可以拿它跑自己的 adapter 并公开
  结果：这也是别人同样可以用来衡量我们的清单。
  [Provider Conformance Profile →](../spec/PROVIDER-CONFORMANCE.md) ·
  [Fix Verification Profile（FVP-1）→](../spec/FIX-VERIFICATION.md)

判定可以在事后离线复核，不需要工作区：

```sh
dvalin verify-fix record.json    # 用记录自身的证据重新推导哈希和结论
```

## 给安全评审的证据

DvalinCode 维护项目级治理证据，便于开源用户和企业安全评审：

- **威胁模型** —— 被审查的改动可能如何影响对它自己的判定，以及 MCP 访问、出站、审计篡改、
  供应链和沙箱逃逸；每一项都写明防护措施和剩余缺口。[威胁模型 →](../THREAT-MODEL.md)
- **OpenSSF Scorecard 支持** —— 定时 Scorecard workflow、SARIF 上传、CodeQL、Dependabot、
  CODEOWNERS、最小权限 workflow permissions，以及固定 SHA 的 GitHub Actions。
  [控制映射 →](../security/OPENSSF-SCORECARD.md)
- **ISO/IEC 42001 对齐** —— AI 管理体系范围、AI policy、角色映射、风险登记、AI 变更分级、
  必留记录和审查节奏。[AIMS 对齐 →](../governance/ISO-42001-AIMS.md)
- **AI 变更影响评估** —— 面向模型/provider 行为、prompt、权限、工具、审计日志或发布安全
  变更的可复用模板。[模板 →](../governance/AI-CHANGE-IMPACT-ASSESSMENT.md)
- **发布溯源** —— 每个发布归档都有 Sigstore 构建证明，可用
  `gh attestation verify <文件> --repo arthurpanhku/dvalincode` 核验。
- **高合规使用姿态** —— 本地优先的数据处理、受策略约束的命令、最小化审计记录，以及面向
  金融、医疗、安全敏感 SaaS 和企业内部使用的发布供应链证据。

这些文档是实现证据和运行流程，不代表项目已经获得第三方 ISO 认证。
