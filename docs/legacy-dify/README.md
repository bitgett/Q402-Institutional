# Legacy Dify workflow exports (governance engine migration)

Archived Dify DSL exports, preserved before the Dify account is decommissioned (2026-08/09).
These are the source-of-truth "recipes" being rebuilt in-code (SCA-543 拆单 A).

| File | App | Notes |
|---|---|---|
| governance-3.0-test.dify.yml | 测试 Governance 3.0 (author: Marin) | User-facing proposal chat assistant. Model: gpt-4o-mini. 5-dimension insight rubric (Impact / Feasibility & Alignment / Value & Sustainability / Innovation & Differentiation / Risk & Mitigation, scale Poor-Adequate-Good-Excellent). Input contract: proposal_content = JSON string {title, body, start, end, snapshot, choices, discussion[, app:"snapshot-v1"]}. Keyword-triggered branches (Full Proposal / AI Insights / FAQ). Knowledge retrieval flag enabled but NO retrieval node in graph (unused). |

Still pending export: the production delegate-voting app (inputs: Risk_Control / Decentralization / Sustainability / Community_Impact + Proposal_Content; output: vote_choice + final_reasoning), and inventory of any chat app.
