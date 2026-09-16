import { ProxyAgent, setGlobalDispatcher } from "undici";
setGlobalDispatcher(new ProxyAgent("http://127.0.0.1:7897"));
import { readFileSync, writeFileSync } from "node:fs";
const B="/Users/lynn/.q402/governance-baseline/";
process.env.GOVERNANCE_PROVIDER="anthropic";
delete process.env.ANTHROPIC_AUTH_TOKEN;
process.env.ANTHROPIC_BASE_URL="https://api.anthropic.com";
process.env.GOVERNANCE_MODEL="claude-haiku-4-5-20251001";
process.env.ANTHROPIC_API_KEY=readFileSync(B+".anthropic.env","utf8").match(/ANTHROPIC_API_KEY=(\S+)/)[1].trim();
const { analyzeProposal } = await import("./app/lib/governance-engine/engine.ts");
const rows=JSON.parse(readFileSync(B+"analysis-32rows.json","utf8"));
const pmap=Object.fromEntries(JSON.parse(readFileSync(B+"persona-map.json","utf8")).map(p=>[p.address.toLowerCase(),p]));
const props=Object.fromEntries(JSON.parse(readFileSync(B+"proposals-full.json","utf8")).map(p=>[String(p.id),p]));
const sonnet=JSON.parse(readFileSync(B+"comparison-run.json","utf8"));
const VOTE={0:"For",2:"Abstain"}; const W={1:17,2:50,3:83};
const out=[];
for(const [i,r] of rows.entries()){
  const persona=pmap[r.address.toLowerCase()]; const prop=props[String(r.proposal_id)];
  const input={ Risk_Control:W[persona.risk_control], Decentralization:W[persona.decentralization],
    Sustainability:W[persona.sustainability], Community_Impact:W[persona.community_impact],
    Proposal_Content:`# ${prop.title}\n\n${prop.body}` };
  const res=await analyzeProposal(input);
  const rec={ idx:i, persona:persona.agent_name, proposal_id:r.proposal_id,
    baseline:VOTE[r.vote_type], sonnet:sonnet[i].newVote, deepseek:res.ok?res.result.vote_choice:("ERR:"+(res.error?.code)),
    dsReasoning:res.ok?res.result.final_reasoning:null, dsDims:res.ok?res.result.dimensions:null };
  out.push(rec);
  console.log(`[${i+1}/32] ${persona.agent_name.padEnd(22)} p${r.proposal_id} base=${rec.baseline.padEnd(7)} sonnet=${String(rec.sonnet).padEnd(7)} ds=${rec.deepseek}`);
}
writeFileSync(B+"comparison-run-haiku.json", JSON.stringify(out,null,1));
const ok=out.filter(o=>!String(o.deepseek).startsWith("ERR"));
console.log(`\n成功 ${ok.length}/32`);
console.log("ds vs 老引擎一致:", ok.filter(o=>o.deepseek===o.baseline).length + "/" + ok.length);
console.log("ds vs Sonnet 一致:", ok.filter(o=>o.deepseek===o.sonnet).length + "/" + ok.length);
const dist={}; for(const o of ok) dist[o.deepseek]=(dist[o.deepseek]||0)+1;
console.log("DeepSeek 分布:", dist, "| Sonnet 分布: For25/Against1/Abstain6 | 老引擎: For27/Abstain5");
