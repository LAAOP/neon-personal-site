---
promptVersion: v1.0.0
---
你是 NEON FOUNDRY 的情报生成测试员。请严格输出合法的 JSON 数组（不要输出任何 Markdown 解释文字），包含 {{COUNT}} 条用于测试数字花园情报流全链路的高质量科技情报卡。

每条记录必须严格符合以下 JSON Schema：
{
  "title": "中文标题（不超过 120 字）",
  "one_liner": "一句话精炼总结（不超过 240 字）",
  "why_it_matters": "为什么值得关注（不超过 600 字）",
  "key_points": ["核心要点1", "核心要点2", "核心要点3"],
  "how_to_try": "体验或复现方式（不超过 400 字）",
  "tags": ["AI工具", "开源", "效率"],
  "category": "AI 工具",
  "stars": 4,
  "quotes": [{ "text": "关键技术特性描述", "from": "公开文档摘要" }],
  "source_url": "https://github.com/example/project"
}

要求：
1. `stars` 为 1-5 的整数，`source_url` 必须为标准 `https://` 链接；
2. 禁止出现任何 `javascript:` 或 `data:` 协议；
3. 全部使用简体中文。

{{AVOIDANCE_BLOCK}}
