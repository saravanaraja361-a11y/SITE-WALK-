import fs from "node:fs";
import path from "node:path";

/**
 * PARALLEL AI EXECUTION ARCHITECTURE
 * ===================================
 * 
 * Each API key has its own rate limit (free tier: 15 req/min = 6s gap)
 * Instead of sequential rotation (1 key at a time), we run ALL keys in parallel
 * 
 * Throughput Calculation:
 * - Single key: 15 requests/minute
 * - 6 Gemini keys in parallel: 90 requests/minute (6× improvement)
 * - With batching (10 products/request): 900 products/minute via AI
 * 
 * Expected Runtime for 25,000 products:
 * - 90% resolved by rule engine (22,500 products) = ~0 min (instant)
 * - 10% sent to AI (2,500 products) = 250 batches
 * - At 90 batches/minute = ~3 minutes for AI
 * - Plus crawling/PDP checks = ~5-7 minutes total
 * 
 * Target: 10-12 minutes (achievable with this architecture)
 */

function loadDotEnv() {
  const envPath = path.resolve(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    if (!process.env[k]) process.env[k] = v;
  }
}

loadDotEnv();

export function isAiConfigured() {
  const hasGemini = Boolean(process.env.GEMINI_API_KEY);
  const hasAzure = Boolean(process.env.AZURE_OPENAI_API_KEY && process.env.AZURE_OPENAI_ENDPOINT && process.env.AZURE_OPENAI_DEPLOYMENT);
  const hasOpenAI = Boolean(process.env.OPENAI_API_KEY);
  const hasGrok = Boolean(process.env.GROK_API_KEY);
  return hasGemini || hasAzure || hasOpenAI || hasGrok;
}

function getApiKeys() {
  const geminiKeys = [
    process.env.GEMINI_API_KEY,
    process.env.GEMINI_API_KEY_2,
    process.env.GEMINI_API_KEY_3,
    process.env.GEMINI_API_KEY_4,
    process.env.GEMINI_API_KEY_5,
    process.env.GEMINI_API_KEY_6,
  ].filter(Boolean);

  const azureKeys = [
    process.env.AZURE_OPENAI_API_KEY,
    process.env.AZURE_OPENAI_API_KEY_2,
    process.env.AZURE_OPENAI_API_KEY_3,
    process.env.AZURE_OPENAI_API_KEY_4,
    process.env.AZURE_OPENAI_API_KEY_5,
    process.env.AZURE_OPENAI_API_KEY_6,
  ].filter(Boolean);

  const openaiKeys = [
    process.env.OPENAI_API_KEY,
    process.env.OPENAI_API_KEY_2,
    process.env.OPENAI_API_KEY_3,
    process.env.OPENAI_API_KEY_4,
    process.env.OPENAI_API_KEY_5,
    process.env.OPENAI_API_KEY_6,
  ].filter(Boolean);

  const grokKeys = [
    process.env.GROK_API_KEY,
    process.env.GROK_API_KEY_2,
    process.env.GROK_API_KEY_3,
    process.env.GROK_API_KEY_4,
    process.env.GROK_API_KEY_5,
    process.env.GROK_API_KEY_6,
  ].filter(Boolean);

  return { geminiKeys, azureKeys, openaiKeys, grokKeys };
}

let aiQuotaExhausted = false;
let aiQueue = Promise.resolve();
let activeGeminiKeyIndex = 0;
const aiVisualCache = new Map();

// PARALLEL AI CALLS: Per-key queues for true parallel execution
// Each API key has its own rate limit (15 req/min = 6s gap on free tier)
// By running all keys in parallel, we get 6× throughput
const keyQueues = new Map(); // keyIndex -> { queue: Promise, lastCall: timestamp, key: string }
const AI_MIN_GAP_MS = 6000; // 6 seconds per key (15 req/min)

function getKeyQueueState(keyIndex, apiKey) {
  if (!keyQueues.has(keyIndex)) {
    keyQueues.set(keyIndex, { queue: Promise.resolve(), lastCall: 0, key: apiKey });
  }
  return keyQueues.get(keyIndex);
}

async function enqueueAiFor(keyIndex, apiKey, fn) {
  const state = getKeyQueueState(keyIndex, apiKey);
  const run = state.queue.then(async () => {
    const wait = state.lastCall + AI_MIN_GAP_MS - Date.now();
    if (wait > 0) {
      console.log(`[AI Parallel] Key ${keyIndex + 1} waiting ${Math.round(wait)}ms before call`);
      await new Promise((r) => setTimeout(r, wait));
    }
    state.lastCall = Date.now();
    return fn();
  });
  state.queue = run.catch(() => { });
  return run;
}

// Load balancer: pick the key with the shortest wait time
// If multiple keys have equal wait time, use round-robin for distribution
let roundRobinIndex = 0;
function pickBestKeyIndex(keyCount) {
  let bestKey = 0;
  let bestWait = Infinity;
  const now = Date.now();
  const readyKeys = [];

  // First pass: find all keys with the minimum wait time
  for (let i = 0; i < keyCount; i++) {
    const state = keyQueues.get(i);
    const wait = state ? Math.max(0, state.lastCall + AI_MIN_GAP_MS - now) : 0;
    if (wait < bestWait) {
      bestWait = wait;
      readyKeys.length = 0; // Clear previous candidates
      readyKeys.push(i);
    } else if (wait === bestWait) {
      readyKeys.push(i);
    }
  }

  // If multiple keys have the same wait time, use round-robin among them
  if (readyKeys.length > 1) {
    const candidate = readyKeys[roundRobinIndex % readyKeys.length];
    roundRobinIndex++;
    return candidate;
  }

  return readyKeys[0] || 0;
}

function toGeminiParts(systemPrompt, userContent) {
  const parts = [{ text: `System: ${systemPrompt}\n\nUser:` }];
  if (typeof userContent === "string") {
    parts.push({ text: userContent });
    return parts;
  }
  if (Array.isArray(userContent)) {
    for (const item of userContent) {
      if (!item) continue;
      if (item.type === "text" && item.text) {
        parts.push({ text: String(item.text) });
      } else if (item.type === "image_url" && item.image_url?.url) {
        const m = String(item.image_url.url).match(/^data:([^;]+);base64,(.+)$/);
        if (m) {
          parts.push({ inlineData: { mimeType: m[1], data: m[2] } });
        }
      }
    }
    return parts;
  }
  parts.push({ text: JSON.stringify(userContent ?? "") });
  return parts;
}



async function callChatJson(systemPrompt, userContent) {
  if (aiQuotaExhausted) return null;
  const { geminiKeys, azureKeys, openaiKeys, grokKeys } = getApiKeys();
  const hasGemini = geminiKeys.length > 0;
  const hasAzure = azureKeys.length > 0 && Boolean(process.env.AZURE_OPENAI_ENDPOINT && process.env.AZURE_OPENAI_DEPLOYMENT);
  const hasOpenAI = openaiKeys.length > 0;
  const hasGrok = grokKeys.length > 0;
  if (!hasGemini && !hasAzure && !hasOpenAI && !hasGrok) return null;

  // Prefer Gemini native API (REST API) with PARALLEL execution
  if (hasGemini) {
    const configuredModel = (process.env.GEMINI_MODEL || "gemini-3.5-flash-lite").trim();
    const modelCandidates = [
      configuredModel,
      "gemini-3.5-flash-lite",
    ].filter((model, index, all) => model && all.indexOf(model) === index);

    // Pick the best key (least busy) for this request
    const keyIndex = pickBestKeyIndex(geminiKeys.length);
    const apiKey = geminiKeys[keyIndex];

    const geminiResult = await enqueueAiFor(keyIndex, apiKey, async () => {
      if (aiQuotaExhausted) return null;
      console.log(`[AI Parallel] Using Gemini key ${keyIndex + 1}/${geminiKeys.length}`);

      let shouldTryNextKey = false;
      for (const model of modelCandidates) {
        if (shouldTryNextKey) break;
        for (const apiVersion of ["v1beta", "v1"]) {
          try {
            const url = `https://generativelanguage.googleapis.com/${apiVersion}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

            const body = {
              contents: [{ parts: toGeminiParts(systemPrompt, userContent) }],
              generationConfig: { temperature: 0, responseMimeType: "application/json" },
            };

            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 35000);

            let res;
            try {
              res = await fetch(url, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body),
                signal: controller.signal,
              });
            } finally {
              clearTimeout(timer);
            }

            if (res.status === 429 || res.status === 503) {
              console.warn(`[AI Parallel] Key ${keyIndex + 1} rate-limited (HTTP ${res.status}). Will try next request on another key.`);
              shouldTryNextKey = true;
              break;
            }
            if (res.status === 404) {
              console.warn(`[AI Parallel] Model ${model} unavailable via ${apiVersion}; trying next...`);
              continue;
            }
            if (!res.ok) {
              const errTxt = await res.text().catch(() => "");
              throw new Error(`Gemini API HTTP ${res.status}: ${errTxt.slice(0, 200)}`);
            }

            const data = await res.json();
            const text = data?.candidates?.[0]?.content?.parts?.map(part => part.text || "").join("\n") || "{}";
            const jsonMatch = text.match(/\{[\s\S]*\}/);
            const jsonStr = jsonMatch ? jsonMatch[0] : text;

            activeGeminiKeyIndex = keyIndex;
            console.log(`[AI Parallel] Key ${keyIndex + 1} succeeded`);
            return JSON.parse(jsonStr);
          } catch (err) {
            const errMsg = err.message || String(err);
            if (/429|quota|rate limit/i.test(errMsg)) {
              shouldTryNextKey = true;
              break;
            }
            if (/503|unavailable/i.test(errMsg)) {
              shouldTryNextKey = true;
              break;
            }
            console.warn(`[AI Parallel] Error on key ${keyIndex + 1}:`, errMsg);
            shouldTryNextKey = true;
            break;
          }
        }
      }
      return null;
    });

    if (geminiResult) return geminiResult;
    if (!hasAzure && !hasOpenAI && !hasGrok) return null;
  }

  // Gemini failed (invalid model/key/quota). Try OpenAI, Azure, or Grok below.
  const keys = hasAzure ? azureKeys : (hasOpenAI ? openaiKeys : grokKeys);
  const isAzure = hasAzure;
  const isGrok = hasGrok && !hasAzure && !hasOpenAI;

  const buildRequest = (apiKey) => {
    let url, headers, model;
    if (isAzure) {
      const endpoint = process.env.AZURE_OPENAI_ENDPOINT.replace(/\/+$/, "");
      const dep = process.env.AZURE_OPENAI_DEPLOYMENT;
      const ver = process.env.AZURE_OPENAI_API_VERSION || "2024-10-21";
      url = `${endpoint}/openai/deployments/${encodeURIComponent(dep)}/chat/completions?api-version=${encodeURIComponent(ver)}`;
      headers = {
        "Content-Type": "application/json",
        "api-key": apiKey,
      };
    } else if (isGrok) {
      const base = (process.env.GROK_BASE_URL || "https://api.x.ai/v1").replace(/\/+$/, "");
      url = `${base}/chat/completions`;
      model = process.env.GROK_MODEL || "grok-beta";
      headers = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      };
    } else {
      const base = (process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/+$/, "");
      url = `${base}/chat/completions`;
      model = process.env.OPENAI_MODEL || "gpt-4o-mini";
      headers = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      };
    }
    return { url, headers, model };
  };

  const body = {
    response_format: { type: "json_object" },
    temperature: 0,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userContent },
    ],
  };

  // OpenAI/Azure/Grok fallback with PARALLEL execution
  const fallbackKeyIndex = pickBestKeyIndex(keys.length);
  const fallbackApiKey = keys[fallbackKeyIndex];

  return enqueueAiFor(fallbackKeyIndex, fallbackApiKey, async () => {
    if (aiQuotaExhausted) return null;
    const provider = isAzure ? 'Azure' : (isGrok ? 'Grok' : 'OpenAI');
    console.log(`[AI Parallel] Using ${provider} key ${fallbackKeyIndex + 1}/${keys.length}`);

    const { url, headers, model } = buildRequest(fallbackApiKey);
    const requestBody = { ...body, ...(model ? { model } : {}) };

    for (let attempt = 0; attempt < 2; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 35000);
      try {
        const res = await fetch(url, {
          method: "POST",
          headers,
          body: JSON.stringify(requestBody),
          signal: controller.signal,
        });
        if (res.status === 429) {
          const errTxt = await res.text().catch(() => "");
          if (attempt === 0 && !/daily|billing|plan/i.test(errTxt)) {
            await new Promise(r => setTimeout(r, 4000));
            continue;
          }
          console.warn(`[AI Parallel] Rate limit on key ${fallbackKeyIndex + 1}. Will try next request on another key.`);
          break;
        }
        if (res.status === 503) {
          console.warn(`[AI Parallel] Service unavailable on key ${fallbackKeyIndex + 1}. Will try next request on another key.`);
          break;
        }
        if (!res.ok) {
          const errTxt = await res.text().catch(() => "");
          throw new Error(`AI API HTTP ${res.status}: ${errTxt.slice(0, 200)}`);
        }
        const data = await res.json();
        const content = data?.choices?.[0]?.message?.content || "{}";
        const provider = isAzure ? 'Azure' : (isGrok ? 'Grok' : 'OpenAI');
        console.log(`[AI Parallel] ${provider} key ${fallbackKeyIndex + 1} succeeded`);
        return JSON.parse(content);
      } finally {
        clearTimeout(timer);
      }
    }

    // All keys failed
    aiQuotaExhausted = true;
    console.warn("[AI Parallel] All API keys exhausted or failed. Disabling remaining AI calls for this run.");
    return null;
  });
}

async function fetchImageAsDataUrl(imageUrl) {
  if (!imageUrl) return "";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(imageUrl, {
      signal: controller.signal,
      headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36" },
    });
    if (!res.ok) return "";
    const ct = (res.headers.get("content-type") || "image/jpeg").split(";")[0];
    if (!ct.startsWith("image/")) return "";
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > 4 * 1024 * 1024) return "";
    return `data:${ct};base64,${buf.toString("base64")}`;
  } catch {
    return "";
  } finally {
    clearTimeout(timer);
  }
}

export async function verifyMismatchesWithAI({ market, department, subcategory, items }) {
  if (!isAiConfigured() || !items?.length) return new Map();

  const useVision = String(process.env.AI_USE_VISION || "true").toLowerCase() !== "false";
  const results = new Map();
  const pendingItems = [];
  for (const x of items) {
    const ck = `${x.productID}|${department}|${subcategory}`;
    if (aiVisualCache.has(ck)) results.set(x.productID, aiVisualCache.get(ck));
    else pendingItems.push(x);
  }
  if (!pendingItems.length) return results;

  const BATCH_SIZE = useVision ? 10 : 25;
  const sys = `You are an e-commerce visual QA specialist for Marks & Spencer (${market}).
Check whether each product's ACTUAL IMAGE (and title/description if provided) matches the expected category "${department} > ${subcategory}".
Return JSON: { "decisions": [ { "productID": "...", "status": "MATCH" | "MISMATCH", "reason": "concise 1-sentence visual/category check" } ] }`;

  for (let i = 0; i < pendingItems.length; i += BATCH_SIZE) {
    const slice = pendingItems.slice(i, i + BATCH_SIZE);
    if (aiQuotaExhausted) break;
    const dataUrls = await Promise.all(
      slice.map(x => (useVision && x.imageUrl ? fetchImageAsDataUrl(x.imageUrl) : Promise.resolve("")))
    );
    const meta = [];
    const contentParts = [];

    slice.forEach((x, idx) => {
      const dataUrl = dataUrls[idx];
      meta.push({
        productID: x.productID,
        productName: x.productName,
        description: (x.description || "").slice(0, 250),
        hasImage: Boolean(dataUrl),
      });
      if (dataUrl) {
        contentParts.push({ type: "text", text: `Product ${x.productID} (${x.productName}):` });
        contentParts.push({ type: "image_url", image_url: { url: dataUrl } });
      }
    });

    contentParts.unshift({
      type: "text",
      text: JSON.stringify({ market, department, subcategory, products: meta }),
    });

    try {
      const parsed = await callChatJson(sys, contentParts.length > 1 ? contentParts : contentParts[0].text);
      for (const d of parsed?.decisions || []) {
        if (d.productID && (d.status === "MATCH" || d.status === "MISMATCH")) {
          const val = {
            aiVisualStatus: d.status,
            aiVisualReason: `[AI Visual] ${d.reason || "Checked by AI"}`,
          };
          results.set(d.productID, val);
          aiVisualCache.set(`${d.productID}|${department}|${subcategory}`, val);
        }
      }
    } catch (err) {
      console.warn(`[AI Visual Review] Batch failed for ${department} > ${subcategory}:`, err.message);
    }
  }
  return results;
}

export async function validateNonApparelCategoryWithAI({ market, department, subcategory, items }) {
  if (!isAiConfigured() || !items?.length) return new Map();

  const useVision = String(process.env.AI_USE_VISION || "true").toLowerCase() !== "false";
  const results = new Map();
  const BATCH_SIZE = useVision ? 6 : 20;
  const sys = `You are an e-commerce visual QA specialist for Marks & Spencer (${market}).
This is a "${department} > ${subcategory}" page (Home, Offers, or Christmas) where clothing keyword rules do not apply.
Check whether each product's image and title genuinely belong on "${department} > ${subcategory}".
Return JSON: { "decisions": [ { "productID": "...", "status": "MATCH" | "MISMATCH", "reason": "concise 1-sentence reason" } ] }`;

  for (let i = 0; i < items.length; i += BATCH_SIZE) {
    const slice = items.slice(i, i + BATCH_SIZE);
    if (aiQuotaExhausted) break;
    const dataUrls = await Promise.all(
      slice.map(x => (useVision && x.imageUrl ? fetchImageAsDataUrl(x.imageUrl) : Promise.resolve("")))
    );
    const meta = [];
    const contentParts = [];

    slice.forEach((x, idx) => {
      const dataUrl = dataUrls[idx];
      meta.push({ productID: x.productID, productName: x.productName, hasImage: Boolean(dataUrl) });
      if (dataUrl) {
        contentParts.push({ type: "text", text: `Product ${x.productID} (${x.productName}):` });
        contentParts.push({ type: "image_url", image_url: { url: dataUrl } });
      }
    });

    contentParts.unshift({
      type: "text",
      text: JSON.stringify({ market, department, subcategory, products: meta }),
    });

    try {
      const parsed = await callChatJson(sys, contentParts.length > 1 ? contentParts : contentParts[0].text);
      for (const d of parsed?.decisions || []) {
        if (d.productID && (d.status === "MATCH" || d.status === "MISMATCH")) {
          results.set(d.productID, {
            aiVisualStatus: d.status,
            aiVisualReason: `[AI Visual ${department}] ${d.reason || "Checked by AI"}`,
          });
        }
      }
    } catch (err) {
      console.warn(`[AI ${department} Visual Check] Batch failed for ${subcategory}:`, err.message);
    }
  }
  return results;
}

export async function generateDraftRuleWithAI({ market, department, subcategory, sampleProducts, knownTypes }) {
  if (!isAiConfigured() || !sampleProducts?.length) return null;

  const sys = `You are a QA rule architect for Marks & Spencer.
A new subcategory "${department} > ${subcategory}" was discovered without a hardcoded rule.
Given sample product titles and the list of valid TYPES keys, generate a draft rule JSON for approval.
Return JSON:
{
  "allow": ["typeKey1", ...],
  "deny": ["excludedTypeKey1", ...],
  "acceptAny": boolean,
  "rationale": "1-2 sentence explanation"
}
Only use keys from validTypes in allow/deny. Set acceptAny=true only for mixed collections/offers/brands/non-clothing categories.`;

  try {
    const parsed = await callChatJson(
      sys,
      JSON.stringify({
        market,
        department,
        subcategory,
        sampleTitles: sampleProducts.slice(0, 15).map(p => p.productName).filter(Boolean),
        validTypes: knownTypes,
      })
    );
    if (!parsed || typeof parsed !== "object") return null;
    const validSet = new Set(knownTypes);
    const allow = Array.isArray(parsed.allow) ? parsed.allow.filter(t => validSet.has(t)) : [];
    const deny = Array.isArray(parsed.deny) ? parsed.deny.filter(t => validSet.has(t)) : [];
    return {
      draftRule: {
        allow: parsed.acceptAny ? knownTypes : allow,
        ...(deny.length ? { deny } : {}),
        ...(parsed.acceptAny ? { acceptAny: true } : {}),
      },
      rationale: parsed.rationale || "AI-generated draft rule from sampled products",
    };
  } catch (err) {
    console.warn(`[AI Draft Rule] Failed for ${department} > ${subcategory}:`, err.message);
    return null;
  }
}

export async function summarizeCrossMarketAnomaliesWithAI({ label, categorySummary, totalMismatches, total401 }) {
  if (!isAiConfigured()) return "";
  const sys = `You are a QA lead reviewing an automated M&S multi-category validation run.
Write a concise 3-5 bullet executive summary highlighting the biggest anomalies, broken images (HTTP 401), high-mismatch categories, or WAF/coverage gaps.
Return JSON: { "summary": "bulleted text" }`;

  try {
    const parsed = await callChatJson(
      sys,
      JSON.stringify({
        market: label,
        totalCategories: categorySummary.length,
        totalMismatches,
        total401,
        topIssueCategories: categorySummary
          .filter(c => c.Mismatches > 0 || c.HTTP401 > 0 || c.FilterIssues > 0 || c.Status === "ERROR" || c.Status === "WAF_BLOCKED")
          .slice(0, 25),
      })
    );
    return parsed?.summary || "";
  } catch (err) {
    console.warn("[AI Summary] Failed:", err.message);
    return "";
  }
}