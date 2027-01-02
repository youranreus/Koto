# 单次请求的输出速率怎么算

2027-01-02 · [#215](https://github.com/youranreus/Koto/issues/215) 讨论材料。以下时间均以秒计，N 为同一次模型请求的输出 token 总数。

## 公开基准的计量口径

| 基准 | 单次请求 | 一块含多个 token 时 |
| --- | --- | --- |
| [vLLM bench serve](https://docs.vllm.ai/en/v0.36.0/benchmarking/cli/) | 平均每个输出 token 的耗时 TPOT = (端到端延迟 − 首次输出延迟 TTFT) / (N − 1)。取倒数得到 token/s。 | 相邻流式输出的时间差记为一次 ITL，块内不补零。TPOT 仍按 token 数计算。 |
| [NVIDIA GenAI-Perf](https://docs.nvidia.com/deeplearning/triton-inference-server/user-guide/docs/perf_analyzer/genai-perf/README.html#metrics) | 每用户输出速率为 (N − 1) / 生成阶段时长。全局吞吐量则按整个基准期间的总输出量计算。 | ITL 为两次响应的时间差除以后一次响应新增的 token 数。 |
| [NVIDIA AIPerf](https://docs.nvidia.com/aiperf/reference/ai-perf-metrics-reference) | 开启逐块服务端用量统计后，若首个内容块的累计 token 数 K 满足 0 < K < N，可按 N − K 计算首块之后的平均每 token 耗时。 | K 与 N 采用相同的服务端计数范围，包含推理 token。 |

## 首批输出如何计时

首块与末块均指有输出的内容块，末尾单独回传用量的事件不延长计时。按上表 AIPerf 的逐块口径，用 `(N − K) / (末块到达时间 − 首块到达时间)`。例如首块含 4 个 token，0.5 秒后收到末块，累计 24 个 token，得到 40 token/s。若套用首块仅含 1 个 token 的假设，则得到 46 token/s。

只有确认首块为单个 token 时才能直接取 K = 1。若只有一个块、时间差非正、计数范围不一致，或无法把用量归到同一次请求，建议隐藏该值。整轮输出量除以整轮耗时会计入首块等待和工具调用等时间，应另作指标。

## Magpie 的取舍

核对了 [yetone/magpie 的固定版本](https://github.com/yetone/magpie/tree/a736d4ea41499ebe5be4868accb80bfac5c09ea1/internal/usage)。它能拿到的数据随来源变化，网关请求与会话日志采用不同的筛选条件。

- [DecodeOf 与 DecodeWindow](https://github.com/yetone/magpie/blob/a736d4ea41499ebe5be4868accb80bfac5c09ea1/internal/usage/usage.go#L784-L919) 用符合计时范围的输出量除以请求耗时减去起始等待的差值，未扣首个 Token。能观察到推理起点时可以纳入推理。已知有推理但起点不可见时，扣除推理 Token，从首次正文开始计时。缺少必要时间、窗口不足 100 毫秒、速度超过 10,000 Token/秒或疑似缓存后集中吐出时，跳过该样本。
- [Row.Decode 与 Row.Floor](https://github.com/yetone/magpie/blob/a736d4ea41499ebe5be4868accb80bfac5c09ea1/internal/usage/ledger.go#L1120-L1198) 对从 Codex 日志读取的单次调用额外要求至少 1 秒且至少 100 个有效输出 Token。另有速度下界，和可测的生成速率分开。这个门槛有特定数据来源，不能当成通用基准。
- [Totals.Speed](https://github.com/yetone/magpie/blob/a736d4ea41499ebe5be4868accb80bfac5c09ea1/internal/usage/usage.go#L755-L767) 用中位数概括多个请求，降低慢请求对排名的影响。Koto 要描述这一轮生成了多少内容、用了多少生成时间，按时长加权符合这个目标。

## 对 Koto #215 的建议

[轮次时间](../../packages/protocol/src/session.ts#L216-L235)包含工具和等待。[Codex 适配器](../../apps/machine/src/harness/codex-adapter.ts#L2094-L2124)上报会话累计输出量，[Claude 适配器](../../apps/machine/src/harness/claude-adapter.ts#L870-L905)上报轮次用量。两者都不能直接拿来除以某一段正文的耗时。

建议在执行机器上按模型调用分别计时。以有效输出增量为分子，以对应的有效时长为分母。只有一个分块时无法测量。网络和 SDK 缓冲仍会影响结果，界面应区分估算值。

实时取最近 3 秒，调用切换时重置窗口，工具执行时冻结。结束后用各段有效增量之和除以对应时长之和。只在官方计数与观测范围一致时校正，避免把隐藏推理、其他调用或子 Agent 的输出算进来。缺少可靠样本则隐藏。3 秒窗口和整轮汇总属于产品选择。
