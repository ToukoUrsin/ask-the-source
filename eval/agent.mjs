// The paper agent loop in Node, for the eval and for scanning papers. Same rules and tools as the browser agent.
import { buildIndex, search, windows } from "../shared/search.js";
import { paperAgentRules, claimRequest } from "../shared/prompts.js";

const URL_ = process.env.RELAY_URL || "https://hk-llm-relay.fly.dev/v1/chat/completions";
const GAP = +(process.env.RELAY_GAP_MS || 2200);
let next = 0;
async function slot() { const now = Date.now(); const at = Math.max(now, next); next = at + GAP; if (at > now) await new Promise((r) => setTimeout(r, at - now)); }
export const usage = { prompt: 0, completion: 0, calls: 0 };

export async function chat(messages, tools, max_tokens = 400) {
  for (let attempt = 0; attempt < 6; attempt++) {
    await slot();
    const r = await fetch(URL_, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + process.env.HK_RELAY_TOKEN },
      body: JSON.stringify({ model: "gpt-6-luna", messages, tools, max_tokens, temperature: 0 }) }).catch((e) => ({ ok: false, status: 0, text: async () => String(e) }));
    if (r.ok) { const j = await r.json(); usage.prompt += j.usage?.prompt_tokens || 0; usage.completion += j.usage?.completion_tokens || 0; usage.calls++; return j.choices[0].message; }
    const body = await r.text();
    if ([401, 402, 403].includes(r.status)) throw new Error("relay " + r.status + " " + body);
    await new Promise((res) => setTimeout(res, (r.status === 429 ? 20000 : 5000) * (attempt + 1)));
  }
  throw new Error("relay failed 6 times");
}

export const FIND = { type: "function", function: { name: "website_find_passages", description: "Search this paper's own text (abstract and body). Returns up to 5 passages, each with its section. Changes nothing.",
  parameters: { type: "object", properties: { query: { type: "string", description: "Words to look for, such as the key terms of the claim." } }, required: ["query"] } } };

/** paper: {title, sections: [{name, sentences}]}. Returns {text, searches}. */
export async function paperAgent(paper, claim, { k = 5, request } = {}) {
  const passages = []; for (const s of paper.sections) passages.push(...windows(s.sentences, s.name));
  const index = buildIndex(passages);
  const messages = [{ role: "system", content: paperAgentRules(paper.title) }, { role: "user", content: request || claimRequest(claim) }];
  const searches = [];
  for (let step = 0; step < 5; step++) {
    const m = await chat(messages, step < 4 ? [FIND] : undefined);
    messages.push(m);
    if (!m.tool_calls?.length) return { text: m.content || "", searches };
    for (const tc of m.tool_calls) {
      let q = ""; try { q = JSON.parse(tc.function.arguments).query || ""; } catch {}
      searches.push(q);
      messages.push({ role: "tool", tool_call_id: tc.id, content: JSON.stringify({ paper: paper.title, passages: search(index, q, k).map(({ section, text }) => ({ section, text })) }) });
    }
  }
  return { text: "", searches };
}
