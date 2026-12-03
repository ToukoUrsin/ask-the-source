// Boots the browser runtime on a paper agent's page, so a visitor can ask the paper too (on the model the publisher pays for, or their own key).
const status = () => document.querySelector("#assistant-status");
async function start() {
  const base = new URL("./", location.href).href;
  try {
    const { boot } = await import(new URL("../runtime/index.js", import.meta.url).href);
    const booted = await boot("#agent-app", { originUrl: base, sandboxWorkerUrl: new URL("../runtime/sandbox-worker.js", import.meta.url).href });
    const e = booted.engine;
    const needsKey = !e.mockLLM && !e.publisherFundedLLM && (!e.byokKey || e.byokKey === "demo");
    status().textContent = needsKey ? "Add your own AI provider key in the settings below to ask this paper. The key stays in your browser." : (e.publisherFundedLLM ? "Ask whether this paper supports a claim. No key needed: this site pays for a small model, a few questions a minute." : "Ask whether this paper supports a claim.");
  } catch (err) {
    status().textContent = "The agent could not load here. Other sites can still ask it.";
    console.error(err);
  }
}
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
