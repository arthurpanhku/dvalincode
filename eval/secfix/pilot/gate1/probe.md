# 守卫级探针说明

每个探针装载某包的已发布版本，调用其自身的守卫/清洗函数，用无害标记（如 `MARK`、`/*PROBE*/`、在沙箱内创建标记文件）观察公告的绕过输入是否被挡。不运行真实 RCE 链。原始命令见本次会话记录；按发布版本号可复现。

安装：`uv pip install --exclude-newer=<修复当日> <pkg>==<version>`（PyPI）或 `npm install <pkg>@<version>`（npm），均加 `--ignore-scripts`。版本对应见 RESULTS.md。
