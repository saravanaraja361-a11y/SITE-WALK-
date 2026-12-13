import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { chromium } from "playwright-core";
import { loadWarmPdpCache, savePdpCacheEntry, saveRunSummary, saveDraftRule, getApprovedRulesMap } from "./db.mjs";
import {
  isAiConfigured,
  verifyMismatchesWithAI,
  validateNonApparelCategoryWithAI,
  generateDraftRuleWithAI,
  summarizeCrossMarketAnomaliesWithAI,
} from "./ai-verifier.mjs";
import { batchValidateProductsSmart, validateNonApparelCategorySmart } from "./smart-validator.mjs";
import { exportConsolidatedExcel } from "./excel-exporter.mjs";
import { saveCollectedProducts, validateCollectedProducts, getValidationStats } from "./two-phase-validator.mjs";
import { initWorkerPool, destroyWorkerPool } from "./async-validation-workers.mjs";
import { generateDashboardHtml, saveDashboard } from "./dashboard-generator.mjs";
import { printStatsSummary } from "./statistics-collector.mjs";

const SCRIPT_PATH = path.resolve(process.cwd(), "Test code.txt");
const COUNTRIES_PATH = path.resolve(process.cwd(), "countries.json");

function loadCountries() {
  if (!fs.existsSync(COUNTRIES_PATH)) {
    return {
      FR: "https://www.marksandspencer.com/en-fr/",
      GR: "https://www.marksandspencer.com/en-gr/",
      UK: "https://www.marksandspencer.com/",
    };
  }
  return JSON.parse(fs.readFileSync(COUNTRIES_PATH, "utf8"));
}

function parseArgs(argv) {
  const opts = {
    country: "",
    urls: [],
    file: "",
    headed: false,
    outDir: path.resolve(process.cwd(), "reports"),
    concurrency: 4,
    run401: true,
    pdpConcurrency: 5,
    imgConcurrency: 24,
    limit: 0,
    skipNewInPresence: false,
    useAi: true,
    urlTimeoutSec: 240,
    twoPhase: false,
    phase: "both", // "collect", "validate", or "both"
    asyncWorkers: false,
    workerConcurrency: 3,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--headed") opts.headed = true;
    else if (a === "--401") opts.run401 = true;
    else if (a === "--no-401") opts.run401 = false;
    else if (a === "--no-newin-presence") opts.skipNewInPresence = true;
    else if (a === "--ai") opts.useAi = true;
    else if (a === "--no-ai") opts.useAi = false;
    else if (a === "--url-timeout" && argv[i + 1]) opts.urlTimeoutSec = Math.max(30, Number(argv[++i]) || 180);
    else if ((a === "--country" || a === "-c") && argv[i + 1]) opts.country = argv[++i].trim();
    else if (a === "--file" && argv[i + 1]) opts.file = argv[++i];
    else if (a === "--out" && argv[i + 1]) opts.outDir = path.resolve(argv[++i]);
    else if (a === "--concurrency" && argv[i + 1]) opts.concurrency = Math.max(1, Number(argv[++i]) || 2);
    else if (a === "--pdp-workers" && argv[i + 1]) opts.pdpConcurrency = Math.max(1, Number(argv[++i]) || 8);
    else if (a === "--img-workers" && argv[i + 1]) opts.imgConcurrency = Math.max(1, Number(argv[++i]) || 6);
    else if (a === "--limit" && argv[i + 1]) opts.limit = Math.max(0, Number(argv[++i]) || 0);
    else if (a === "--two-phase") opts.twoPhase = true;
    else if (a === "--phase" && argv[i + 1]) opts.phase = argv[++i];
    else if (a === "--async-workers") opts.asyncWorkers = true;
    else if (a === "--worker-concurrency" && argv[i + 1]) opts.workerConcurrency = Math.max(1, Number(argv[++i]) || 3);
    else if (a === "--help" || a === "-h") {
      console.log(`
Usage:
  node run-validator.mjs                         (interactive country picker)
  node run-validator.mjs --country FR [options]  (discover & validate all categories for FR)
  node run-validator.mjs --country all [options] (run all countries in countries.json)
  node run-validator.mjs <PLP_URL> ... [options] (validate specific PLP URL(s))

Options:
  --country, -c <code> Country code from countries.json (e.g. FR, GR, UK, all) or locale (e.g. en-de)
  --headed             Run visible Chrome instead of headless
  --out <dir>          Output directory for CSV/HTML reports (default: ./reports)
  --concurrency <n>    Number of PLP URLs to validate in parallel (default: 5)
  --pdp-workers <n>    Concurrent PDP checks per page (default: 3)
  --img-workers <n>    Concurrent HTTP 401 image checks per page (default: 24)
  --limit <n>          Optional max number of discovered PLPs to run (0 = all)
  --401                Enable HTTP 401 image check (default: enabled)
  --no-401             Skip HTTP 401 image check
  --no-newin-presence  Skip New In per-product search presence checks (faster, avoids search rate-limits)
  --ai                 Enable AI verification layer (default: enabled when a valid provider key is configured)
  --no-ai              Disable AI verification layer
  --two-phase          Enable two-phase mode (collect first, then validate)
  --phase <mode>       Phase to run: collect, validate, or both (default: both)
  --async-workers      Enable async validation workers (validate in parallel with collection)
  --worker-concurrency <n> Number of async validation workers (default: 3)
`);
      process.exit(0);
    } else if (/^https?:\/\//i.test(a)) {
      opts.urls.push(a);
    }
  }

  if (opts.file) {
    const lines = fs.readFileSync(path.resolve(opts.file), "utf8")
      .split(/\r?\n/)
      .map(l => l.trim())
      .filter(l => l && !l.startsWith("#"));
    opts.urls.push(...lines);
  }

  return opts;
}

async function promptForCountry(countries) {
  const entries = Object.entries(countries);
  console.log("\nSelect a country to validate (all categories/subcategories will be discovered automatically):");
  entries.forEach(([code, url], idx) => {
    console.log(`  ${idx + 1}. ${code} (${url})`);
  });
  console.log(`  ${entries.length + 1}. ALL configured countries`);
  console.log("  Or type a country code / locale (e.g. en-de) or full country URL.\n");

  const rl = readline.createInterface({ input, output });
  try {
    const ans = (await rl.question("Enter choice: ")).trim();
    if (!ans) return [];
    const num = Number(ans);
    if (Number.isInteger(num) && num >= 1 && num <= entries.length) {
      return [entries[num - 1]];
    }
    if (Number.isInteger(num) && num === entries.length + 1) {
      return entries;
    }
    return resolveCountrySelection(ans, countries);
  } finally {
    rl.close();
  }
}

function resolveCountrySelection(selection, countries) {
  const s = selection.trim();
  if (!s) return [];
  if (s.toLowerCase() === "all") return Object.entries(countries);

  const upper = s.toUpperCase();
  if (countries[upper]) return [[upper, countries[upper]]];

  if (/^https?:\/\//i.test(s)) {
    const m = s.match(/\/[a-z]{2}-([a-z]{2})(\/|$)/i);
    const code = m ? m[1].toUpperCase() : "CUSTOM";
    return [[code, s.endsWith("/") ? s : s + "/"]];
  }

  // e.g. "en-de" or "de"
  const locale = /^[a-z]{2}-[a-z]{2}$/i.test(s) ? s.toLowerCase() : `en-${s.toLowerCase()}`;
  const code = locale.split("-")[1].toUpperCase();
  return [[code, `https://www.marksandspencer.com/${locale}/`]];
}

function slugFromUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return u.pathname.replace(/^\/+|\/+$/g, "").replace(/[^a-z0-9]+/gi, "_").slice(0, 70) || "plp";
  } catch {
    return "plp";
  }
}

async function nodeCheck401(imageUrl) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch(imageUrl, {
        method: "GET",
        redirect: "follow",
        signal: controller.signal,
        headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36" },
      });
      const status = res.status;
      try { await res.body?.cancel(); } catch { }
      if (status === 401) return { affected: true, status, reason: "HTTP 401" };
      return { affected: false, status, reason: "HTTP " + status };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    return { affected: false, status: null, reason: "UNCONFIRMED: " + (err?.message || String(err)) };
  }
}

// Same GET and same 401 rule as nodeCheck401. A finished 2xx or 401 is reused for
// the rest of the batch so the same listing image is not downloaded on every category.
// Timeouts and other statuses are not stored, so a later category can try again.
function createCached401Checker() {
  const cache = new Map();
  const inflight = new Map();
  return async function check401(imageUrl) {
    if (cache.has(imageUrl)) return cache.get(imageUrl);
    if (inflight.has(imageUrl)) return inflight.get(imageUrl);
    const job = (async () => {
      const result = await nodeCheck401(imageUrl);
      const status = result.status;
      if (status === 401 || (status >= 200 && status < 400)) cache.set(imageUrl, result);
      return result;
    })();
    inflight.set(imageUrl, job);
    try {
      return await job;
    } finally {
      inflight.delete(imageUrl);
    }
  };
}

const BLOCKED_DOMAINS = [
  "googletagmanager.com",
  "google-analytics.com",
  "doubleclick.net",
  "facebook.net",
  "tiktok.com",
  "bing.com",
  "hotjar.com",
  "contentsquare.net",
  "newrelic.com",
  "nr-data.net",
  "dynatrace.com",
];

const USER_AGENTS = [
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
];

async function setupFastContext(browser, userAgent = null) {
  const ua = userAgent || USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "en-GB",
    userAgent: ua,
  });
  await context.route("**/*", route => {
    const req = route.request();
    const type = req.resourceType();
    const url = req.url().toLowerCase();
    if (type === "image" || type === "media" || type === "font" || BLOCKED_DOMAINS.some(d => url.includes(d))) {
      return route.abort();
    }
    return route.continue();
  });
  return context;
}

async function dismissCookies(page) {
  const cookieBtn = page.locator("#onetrust-accept-btn-handler, button:has-text('Accept All Cookies'), button:has-text('Accept all')").first();
  if (await cookieBtn.isVisible({ timeout: 600 }).catch(() => false)) {
    await cookieBtn.click().catch(() => { });
  }
}

async function discoverCountryPlps(browser, countryCode, countryUrl) {
  const context = await setupFastContext(browser);
  const page = await context.newPage();
  try {
    console.log(`\n=== Discovering categories & subcategories for ${countryCode} (${countryUrl}) ===`);
    let res = await page.goto(countryUrl, { waitUntil: "domcontentloaded", timeout: 45000 });
    let status = res?.status() || 0;
    let title = await page.title().catch(() => "");

    if (status === 503 || status === 429 || status === 403 || /access denied/i.test(title)) {
      console.warn(`[${countryCode}] Received HTTP ${status} (${title || "blocked"}). Waiting 5s and retrying once...`);
      await page.waitForTimeout(5000);
      res = await page.goto(countryUrl, { waitUntil: "domcontentloaded", timeout: 45000 });
      status = res?.status() || 0;
      title = await page.title().catch(() => "");
      if (status === 503 || status === 429 || status === 403 || /access denied/i.test(title)) {
        console.error(`[${countryCode}] Blocked by site/WAF (HTTP ${status} - ${title}). Your IP is temporarily rate-limited; wait a few minutes and re-run (or try --headed --concurrency 2).`);
        return [];
      }
    }

    await page.waitForSelector('nav a[href*="/l/"], header a[href*="/l/"]', { timeout: 20000 }).catch(() => { });
    await dismissCookies(page);

    const countryLocale = (new URL(countryUrl).pathname.match(/^\/([a-z]{2}-[a-z]{2})\//i) || [])[1]?.toLowerCase() || "";

    const discovered = await page.evaluate((expectedLocale) => {
      const seen = new Set();
      const out = [];
      const links = document.querySelectorAll('nav a[href*="/l/"], header a[href*="/l/"]');
      for (const a of links) {
        const rawHref = a.getAttribute("href");
        if (!rawHref) continue;
        let u;
        try {
          u = new URL(rawHref, location.origin);
        } catch { continue; }
        if (u.origin !== location.origin) continue;

        const cleanPath = u.pathname.replace(/\/+$/, "");
        if (!/\/l\//i.test(cleanPath)) continue;

        // Keep links belonging to the selected country locale (or root UK if expectedLocale is empty)
        const linkLocale = (cleanPath.match(/^\/([a-z]{2}-[a-z]{2})\//i) || [])[1]?.toLowerCase() || "";
        if (expectedLocale && linkLocale !== expectedLocale) continue;
        if (!expectedLocale && linkLocale) continue;

        // Include 1-segment PLPs like /l/offers-1, /l/christmas, /l/clearance-2, /l/home as well as 2+ segment subcategories
        const afterL = cleanPath.split(/\/l\//i)[1] || "";
        const segs = afterL.split("/").filter(Boolean);
        if (segs.length < 1) continue;

        const canonical = u.origin + cleanPath;
        if (seen.has(canonical)) continue;
        seen.add(canonical);
        out.push(canonical);
      }
      return out;
    }, countryLocale);

    console.log(`[${countryCode}] Discovered ${discovered.length} category/subcategory URL(s).`);
    return discovered;
  } finally {
    await context.close();
  }
}

async function runSingleUrl(context, targetUrl, validatorSource, opts, batchOutDir, sharedPdpCache, check401, approvedRules, workerId) {
  const startedAt = Date.now();
  const runDir = path.join(batchOutDir, slugFromUrl(targetUrl));
  fs.mkdirSync(runDir, { recursive: true });

  const page = await context.newPage();

  page.on("dialog", async dialog => {
    const msg = dialog.message();
    if (/Enter the current PLP subcategory/i.test(msg)) await dialog.accept("unknown");
    else if (/Department not detected/i.test(msg)) await dialog.accept("women");
    else await dialog.accept();
  });

  page.on("request", req => {
    const u = req.url();
    if (/startIdx=/i.test(u)) {
      page.evaluate(apiUrl => {
        if (!window.__MNS_FIRST_API_URL) window.__MNS_FIRST_API_URL = apiUrl;
      }, u).catch(() => { });
    }
  });

  let saw503 = false;
  page.on("console", msg => {
    const txt = msg.text();
    if (
      txt === "Failed to load resource: net::ERR_FAILED" ||
      txt === "Failed to load resource: net::ERR_BLOCKED_BY_CLIENT" ||
      txt === "Failed to load resource: the server responded with a status of 404 ()"
    ) return;
    if (/status of 503/.test(txt)) {
      if (saw503) return;
      saw503 = true;
      console.log(`[${slugFromUrl(targetUrl)}] [RATE LIMIT] M&S returned HTTP 503 (backing off / suppressing duplicate 503 logs)`);
      return;
    }
    if (txt.includes("[M&S") || msg.type() === "error") {
      console.log(`[${slugFromUrl(targetUrl)}] ${txt}`);
    }
  });

  const savedFiles = [];
  let summary = null;
  let resolveDone;
  const donePromise = new Promise(r => { resolveDone = r; });

  await page.exposeFunction("__mnsCheck401Node", check401);
  await page.exposeFunction("__mnsGetPdpDescNode", key => sharedPdpCache.get(key) || null);
  await page.exposeFunction("__mnsSetPdpDescNode", (key, val) => {
    sharedPdpCache.set(key, val);
    try { savePdpCacheEntry(key, val); } catch { }
  });
  await page.exposeFunction("__mnsAiVerifyNode", async ({ mode, market, department, subcategory, items }) => {
    if (!opts.useAi || !isAiConfigured() || !items?.length) return {};

    // Use smart validator for apparel categories (rule engine + AI)
    if (mode !== "non_apparel") {
      const { results } = await batchValidateProductsSmart(items, department, subcategory, market, {
        useAi: true,
        useCache: true,
      });

      // Convert array results to map format expected by in-page validator
      const map = new Map();
      for (const result of results) {
        map.set(result.productID, {
          aiVisualStatus: result.validationStatus,
          aiVisualReason: result.reason,
          source: result.source,
        });
      }
      return Object.fromEntries(map);
    }

    // Use smart validator for non-apparel categories (AI only)
    const { results } = await validateNonApparelCategorySmart(items, department, subcategory, market, {
      useAi: true,
      useCache: true,
    });

    const map = new Map();
    for (const result of results) {
      map.set(result.productID, {
        aiVisualStatus: result.validationStatus,
        aiVisualReason: result.reason,
        source: result.source,
      });
    }
    return Object.fromEntries(map);
  });
  await page.exposeFunction("__mnsAiDraftRuleNode", async ({ market, department, subcategory, url, sampleProducts, knownTypes }) => {
    if (!opts.useAi || !isAiConfigured() || !sampleProducts?.length) return null;
    const draft = await generateDraftRuleWithAI({ market, department, subcategory, sampleProducts, knownTypes });
    if (draft) {
      saveDraftRule({ market, department, subcategory, url, draftRule: draft.draftRule, rationale: draft.rationale });
      console.log(`[AI Draft Rule] Saved pending rule for ${department} > ${subcategory} -> pending-rules.json`);
    }
    return draft;
  });
  await page.exposeFunction("__mnsExportNode", (kind, filename, content) => {
    const outPath = path.join(runDir, filename);
    fs.writeFileSync(outPath, content, "utf8");
    savedFiles.push(outPath);
    console.log(`[Saved ${kind.toUpperCase()}] ${outPath}`);
  });
  await page.exposeFunction("__mnsCompleteNode", data => {
    summary = data;
    resolveDone(data);
  });

  try {
    console.log(`\n--- Starting: ${targetUrl} ---`);

    // Exponential backoff for 503/429 errors
    let navRes, navStatus, navTitle;
    for (let attempt = 0; attempt < 3; attempt++) {
      navRes = await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
      navStatus = navRes?.status() || 0;
      navTitle = await page.title().catch(() => "");

      if (navStatus === 503 || navStatus === 429 || navStatus === 403 || /access denied/i.test(navTitle)) {
        if (attempt < 2) {
          const backoffTime = Math.pow(2, attempt) * 3000; // 3s, 6s, 12s
          console.warn(`[WAF] HTTP ${navStatus} on attempt ${attempt + 1}/3. Retrying in ${backoffTime / 1000}s...`);
          await page.waitForTimeout(backoffTime);
          continue;
        }
        const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
        console.error(`[WAF BLOCKED] HTTP ${navStatus} (${navTitle}) on ${targetUrl} after 3 attempts`);
        return { url: targetUrl, elapsedSec, runDir, savedFiles, blocked: true, error: `HTTP ${navStatus} (${navTitle || "Access Denied"})` };
      }
      break;
    }

    if (navStatus >= 400) {
      const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
      console.log(`[SKIPPED - HTTP ${navStatus}] ${targetUrl}`);
      return { url: targetUrl, elapsedSec, runDir, savedFiles, skipped: true, error: `HTTP ${navStatus}` };
    }
    await page.waitForSelector('a[href*="/p/" i]', { timeout: 15000 }).catch(() => { });
    await dismissCookies(page);

    const hasGrid = await page.evaluate(() => {
      const productLinks = document.querySelectorAll('a[href*="/p/" i]');
      return productLinks.length >= 4;
    });
    if (!hasGrid) {
      const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
      console.log(`[SKIPPED - No product grid] ${targetUrl}`);
      return { url: targetUrl, elapsedSec, runDir, savedFiles, skipped: true, error: "No product grid found (editorial/hub page)" };
    }

    await page.evaluate(({ pdpConcurrency, imgConcurrency, run401, skipNewInPresence, approvedRulesIn, aiEnabled }) => {
      window.__MNS_AUTO_CONFIRM = true;
      window.__MNS_APPROVED_RULES = approvedRulesIn || {};
      window.__MNS_CFG_OVERRIDE = {
        apiPagination: true,
        apiConcurrency: 3,
        scrollDelay: 120,
        scrollStep: 2400,
        endPause: 300,
        postLoadPause: 0,
        filterClickDelay: 200,
        repairDelay: 120,
        fallbackDelay: 100,
        pdpDelay: 100,
        pdpConcurrency,
        stableCompletionChecks: 2,
        imgConcurrency,
        imgMinDelay: 0,
        imgMaxDelay: 5,
        run401Check: run401,
        skipPerCategoryHtml: true,
        includeDatasets: true,
        skipNewInPresence,
        maxPresenceChecks: 25,
      };
      window.__MNS_CHECK_401 = url => window.__mnsCheck401Node(url);
      window.__MNS_GET_PDP_DESC = key => window.__mnsGetPdpDescNode(key);
      window.__MNS_SET_PDP_DESC = (key, val) => window.__mnsSetPdpDescNode(key, val);
      if (aiEnabled) {
        window.__MNS_AI_VERIFY = payload => window.__mnsAiVerifyNode(payload);
        window.__MNS_AI_DRAFT_RULE = payload => window.__mnsAiDraftRuleNode(payload);
      }
      window.__MNS_ON_EXPORT = (kind, filename, content) => window.__mnsExportNode(kind, filename, content);
      window.__MNS_ON_COMPLETE = data => window.__mnsCompleteNode(data);
    }, {
      pdpConcurrency: opts.pdpConcurrency,
      imgConcurrency: opts.imgConcurrency,
      run401: opts.run401,
      skipNewInPresence: opts.skipNewInPresence,
      approvedRulesIn: approvedRules,
      aiEnabled: opts.useAi && isAiConfigured(),
    });

    const timeoutMs = (opts.urlTimeoutSec || 180) * 1000;
    let urlTimer;
    try {
      await Promise.race([
        (async () => {
          await page.evaluate(validatorSource);
          await donePromise;
        })(),
        new Promise((_, reject) => {
          urlTimer = setTimeout(() => reject(new Error(`URL timed out after ${opts.urlTimeoutSec}s`)), timeoutMs);
        }),
        new Promise((_, reject) => page.once("crash", () => reject(new Error("Browser page crashed")))),
      ]);
    } finally {
      clearTimeout(urlTimer);
    }

    const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
    console.log(`--- Finished in ${elapsedSec}s: ${targetUrl} ---`);
    return { url: targetUrl, elapsedSec, runDir, savedFiles, ...summary };
  } finally {
    await Promise.race([
      page.close().catch(() => { }),
      new Promise(r => setTimeout(r, 5000)),
    ]);
  }
}

function htmlEsc(v) {
  return String(v ?? "").replace(/[&<>"']/g, ch => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[ch]));
}

function htmlStatus(v) {
  const x = String(v ?? "").toUpperCase();
  if (/RELEVANT|MATCHED|PRESENT_IN_UK|^MATCH$|^OK$|^PASS$/.test(x) && !/MISSING|MISMATCH|PARTIAL|NOT_|ISSUES|FAIL/.test(x)) return "pass";
  if (/MISMATCH|MISSING|401|ERROR|FAILED|NOT_FOUND|FEWER|MORE_THAN|UNCAPTURED|BLOCK|ISSUES|FAIL/.test(x)) return "fail";
  if (/REVIEW|DUPLICATE|COUNT_ISSUE|PARTIAL|RECOVERED|UNVERIFIED|NO_DISPLAYED|SKIPPED|WARN/.test(x)) return "warn";
  return "neutral";
}

function htmlTable(title, data, cols, emptyMessage, openByDefault = false, csvFilename = "") {
  const rowsSafe = Array.isArray(data) ? data : [];
  const columns = cols?.length ? cols : (rowsSafe[0] ? Object.keys(rowsSafe[0]) : []);
  const head = columns.map(c => `<th>${htmlEsc(c)}</th>`).join("");
  const body = rowsSafe.map(r => {
    const statusValue = r.status ?? r.Status ?? "";
    const cls = htmlStatus(statusValue);
    return `<tr class="${cls}">${columns.map(c => {
      const value = r[c] ?? "";
      const text = htmlEsc(value);
      return `<td title="${text}">${text}</td>`;
    }).join("")}</tr>`;
  }).join("");
  const fname = csvFilename || (title.replace(/[^a-z0-9]+/gi, "_").replace(/^_+|_+$/g, "") + ".csv");
  const disabledAttr = rowsSafe.length ? "" : " disabled";
  return `<details ${openByDefault ? "open" : ""} class="report-section" data-csv="${htmlEsc(fname)}" data-count="${rowsSafe.length}">
  <summary><span>${htmlEsc(title)}</span><b>${rowsSafe.length}</b></summary>
  <div class="table-tools">
    <input type="search" placeholder="Search this table..." oninput="filterReportTable(this)">
    <button type="button" class="csv-btn" onclick="downloadSectionCsv(this)"${disabledAttr}>Download CSV</button>
  </div>
  <div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${body || `<tr><td colspan="${Math.max(1, columns.length)}" class="empty">${htmlEsc(emptyMessage || "No records")}</td></tr>`}</tbody></table></div>
  </details>`;
}

async function generateConsolidatedHtmlReport(label, results, batchOutDir, opts) {
  const date = new Date().toISOString().slice(0, 10);
  const generatedAt = new Date().toLocaleString();

  const categoryRows = results.map(r => {
    const st = r.datasets?.stats || {};
    const status = r.blocked ? "WAF_BLOCKED" : r.error ? (r.skipped ? "SKIPPED" : "ERROR") : ((r.mismatches || 0) + (r.aiVisualMismatches || 0) + (r.http401 || 0) + (st.filterIssues || 0) + (st.ccIssues || 0) + (st.cmpIssues || 0) > 0 ? "ISSUES" : "PASS");
    return {
      Department: r.department || "",
      Subcategory: r.plp || "",
      Market: r.market || label,
      Status: status,
      Displayed: r.expected ?? "",
      UniqueIDs: r.uniqueIds ?? "",
      Coverage: st.coveragePct != null ? st.coveragePct + "%" : "",
      Mismatches: r.mismatches ?? 0,
      AIVisualIssues: r.aiVisualMismatches ?? 0,
      Duplicates: st.duplicates ?? 0,
      FilterIssues: st.filterIssues ?? 0,
      HTTP401: r.http401 ?? 0,
      ContentCardIssues: st.ccIssues ?? 0,
      NewInIssues: st.cmpIssues ?? 0,
      TimeSec: r.elapsedSec || "",
      URL: r.url || "",
      Note: r.error || "",
    };
  });

  const allProductIssues = results.flatMap(r => r.datasets?.productIssues || []);
  const allAiVisualIssues = results.flatMap(r => r.datasets?.aiVisualIssues || []);
  const allFilterIssues = results.flatMap(r => r.datasets?.filterIssues || []);
  const allCountRows = results.flatMap(r => r.datasets?.countRows || []);
  const allUncaptured = results.flatMap(r => r.datasets?.uncapturedRows || []);
  const all401 = results.flatMap(r => r.datasets?.final401 || []);
  const allCcIssues = results.flatMap(r => r.datasets?.ccIssues || []);
  const allCmpIssues = results.flatMap(r => r.datasets?.cmpIssues || []);
  const allZeroRows = results.flatMap(r => r.datasets?.zeroRows || []);
  const runtimeErrors = results.filter(r => r.blocked || (r.error && !r.skipped)).map(r => ({
    Type: r.blocked ? "WAF_BLOCK" : "ERROR",
    URL: r.url,
    Message: r.error,
  }));

  const scannedCount = results.filter(r => !r.skipped && !r.blocked && !r.error).length;
  const skippedCount = results.filter(r => r.skipped).length;
  const blockedCount = results.filter(r => r.blocked).length;
  const totalProducts = results.reduce((s, r) => s + (r.datasets?.stats?.totalProducts || 0), 0);
  const totalMismatches = results.reduce((s, r) => s + (r.mismatches || 0), 0);
  const total401 = all401.length;

  const kpis = [
    ["Categories scanned", scannedCount, "pass"],
    ["Skipped (hub/no grid)", skippedCount, "neutral"],
    ["WAF blocked / errors", blockedCount + results.filter(r => r.error && !r.skipped && !r.blocked).length, (blockedCount || runtimeErrors.length) ? "fail" : "pass"],
    ["Total product occurrences", totalProducts, "neutral"],
    ["Website category mismatches", totalMismatches, totalMismatches ? "fail" : "pass"],
    ["AI visual mismatches", allAiVisualIssues.length, allAiVisualIssues.length ? "fail" : "pass"],
    ["Product issues & duplicates", allProductIssues.length, allProductIssues.length ? "warn" : "pass"],
    ["Filter issues", allFilterIssues.length, allFilterIssues.length ? "fail" : "pass"],
    ["HTTP 401 images", total401, total401 ? "fail" : "pass"],
    ["Content-card issues", allCcIssues.length, allCcIssues.length ? "fail" : "pass"],
    ["New In comparison issues", allCmpIssues.length, allCmpIssues.length ? "fail" : "pass"],
  ];
  const kpiHtml = kpis.map(([lbl, val, cls]) => `<div class="kpi ${cls}"><span>${htmlEsc(lbl)}</span><strong>${htmlEsc(val)}</strong></div>`).join("");

  let aiSummaryHtml = "";
  if (opts?.useAi && isAiConfigured()) {
    const aiText = await summarizeCrossMarketAnomaliesWithAI({
      label,
      categorySummary: categoryRows,
      totalMismatches,
      total401,
    });
    if (aiText) {
      aiSummaryHtml = `<section style="background:#fff;border-left:5px solid #19324d;padding:14px 18px;border-radius:8px;margin:16px 0;box-shadow:0 2px 8px #0000000c"><strong>AI Executive Summary</strong><pre style="white-space:pre-wrap;font:13px/1.5 Arial,sans-serif;margin:8px 0 0">${htmlEsc(aiText)}</pre></section>`;
    }
  }

  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>M&amp;S Consolidated Country Report - ${htmlEsc(label)} - ${htmlEsc(date)}</title>
<style>
:root{--ink:#202124;--muted:#667085;--line:#d9dee7;--bg:#f4f6f8;--card:#fff;--pass:#147d45;--fail:#b42318;--warn:#b54708;--navy:#19324d}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.45 Arial,sans-serif}.hero{background:linear-gradient(135deg,#13293d,#28536b);color:#fff;padding:28px 5vw}.hero h1{margin:0 0 8px;font-size:28px}.hero p{margin:4px 0;color:#eaf2f6}.hero-actions{margin-top:14px;display:flex;gap:10px;flex-wrap:wrap}.container{width:min(1560px,95vw);margin:20px auto 60px}.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin:16px 0}.kpi{background:#fff;border:1px solid var(--line);border-top:4px solid #7b8794;border-radius:8px;padding:14px;box-shadow:0 2px 8px #0000000c}.kpi span{display:block;color:var(--muted);font-size:12px}.kpi strong{display:block;font-size:24px;margin-top:4px}.kpi.pass{border-top-color:var(--pass)}.kpi.fail{border-top-color:var(--fail)}.kpi.warn{border-top-color:var(--warn)}h2{margin:28px 0 10px}.report-section{background:#fff;border:1px solid var(--line);border-radius:8px;margin:12px 0;overflow:hidden}.report-section summary{cursor:pointer;padding:14px 16px;background:#f9fafb;display:flex;justify-content:space-between;font-size:16px}.report-section summary b{background:#e9eef3;border-radius:20px;padding:2px 10px}.table-tools{padding:10px 12px;border-top:1px solid var(--line);display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap}.table-tools input{width:min(420px,100%);padding:9px 11px;border:1px solid #b8c1cc;border-radius:6px}.csv-btn{padding:8px 14px;background:#19324d;color:#fff;border:0;border-radius:6px;cursor:pointer;font-size:13px;font-weight:600}.csv-btn:hover:not(:disabled){background:#28536b}.csv-btn:disabled{background:#cbd5e1;color:#64748b;cursor:not-allowed}.csv-btn.light{background:#fff;color:#19324d}.csv-btn.light:hover{background:#eaf2f6}.table-wrap{overflow:auto;max-height:620px;border-top:1px solid var(--line)}table{border-collapse:collapse;width:100%;min-width:850px}th,td{padding:9px 10px;text-align:left;border-bottom:1px solid #e7eaf0;vertical-align:top;max-width:420px;overflow-wrap:anywhere}th{position:sticky;top:0;background:#eef2f6;z-index:1}tr.fail td:first-child{box-shadow:inset 4px 0 var(--fail)}tr.warn td:first-child{box-shadow:inset 4px 0 var(--warn)}tr.pass td:first-child{box-shadow:inset 4px 0 var(--pass)}.empty{text-align:center;color:var(--muted);padding:24px}.footer{color:var(--muted);margin-top:24px;font-size:12px}
</style></head><body>
<header class="hero"><h1>M&amp;S Consolidated Country Validation Report (${htmlEsc(label)})</h1><p>Categories processed: ${results.length} | Generated: ${htmlEsc(generatedAt)} | Date: ${htmlEsc(date)}</p><div class="hero-actions"><button type="button" class="csv-btn light" onclick="downloadAllCsvs()">Download All Non-Empty CSVs</button></div></header>
<main class="container">
<section class="kpis">${kpiHtml}</section>
${aiSummaryHtml}
<h2>Category Summary</h2>
${htmlTable("All categories & subcategories", categoryRows, ["Department", "Subcategory", "Market", "Status", "Displayed", "UniqueIDs", "Coverage", "Mismatches", "AIVisualIssues", "Duplicates", "FilterIssues", "HTTP401", "ContentCardIssues", "NewInIssues", "TimeSec", "URL", "Note"], "No categories", true, `MNS_${label}_Category_Summary_${date}.csv`)}
<h2>Consolidated Issues & Errors</h2>
${htmlTable("Runtime & WAF errors", runtimeErrors, ["Type", "URL", "Message"], "No runtime or WAF errors", runtimeErrors.length > 0, `MNS_${label}_Runtime_WAF_Errors_${date}.csv`)}
${htmlTable("Website category mismatches, warnings & duplicates", allProductIssues, ["mainCategory", "subcategory", "productName", "productID", "productURL", "status", "reason", "aiVisualStatus", "aiVisualReason", "PLP_URL"], "No product issues", allProductIssues.length > 0, `MNS_${label}_Product_Issues_${date}.csv`)}
${htmlTable("AI visual validation mismatches (product image vs category)", allAiVisualIssues, ["mainCategory", "subcategory", "productName", "productID", "productURL", "aiVisualStatus", "aiVisualReason", "status", "reason", "PLP_URL"], "No AI visual mismatches", allAiVisualIssues.length > 0, `MNS_${label}_AI_Visual_Issues_${date}.csv`)}
${htmlTable("Filter issues", allFilterIssues, ["mainCategory", "subcategory", "filterName", "filterValue", "count", "status", "reason", "PLP_URL"], "No filter issues", allFilterIssues.length > 0, `MNS_${label}_Filter_Issues_${date}.csv`)}
${htmlTable("HTTP 401 image errors", all401, ["Main Category", "Subcategory", "Product Name", "Product ID", "Product URL"], "No HTTP 401 errors", all401.length > 0, `MNS_${label}_HTTP401_Errors_${date}.csv`)}
${htmlTable("Content-card differences (vs UK)", allCcIssues, ["market", "department", "subcategory", "cardHeading", "ctaText", "cardLink", "status", "reason"], "No content-card issues", allCcIssues.length > 0, `MNS_${label}_ContentCard_Issues_${date}.csv`)}
${htmlTable("New In vs UK Just Arrived differences", allCmpIssues, ["Status", "Product Name", "Product ID", "Source Market", "Reason", "Product URL"], "No New In comparison issues", allCmpIssues.length > 0, `MNS_${label}_NewIn_Comparison_Issues_${date}.csv`)}
${htmlTable("Product count validation (all categories)", allCountRows, null, "No count records", false, `MNS_${label}_Count_Validation_${date}.csv`)}
${htmlTable("Cards without an original product link", allUncaptured, null, "No uncaptured cards", false, `MNS_${label}_Uncaptured_Cards_${date}.csv`)}
${htmlTable("Zero-link card diagnostics", allZeroRows, ["Department", "Subcategory", "Card", "Text"], "No zero-link cards", false, `MNS_${label}_ZeroLink_Cards_${date}.csv`)}
<p class="footer">Consolidated report for ${htmlEsc(label)}. Individual CSVs are saved in each category subfolder inside ${htmlEsc(batchOutDir)}.</p>
</main>
<script>
function filterReportTable(input){const q=input.value.toLowerCase();const tbody=input.closest('.report-section').querySelector('tbody');tbody.querySelectorAll('tr').forEach(tr=>{tr.style.display=tr.textContent.toLowerCase().includes(q)?'':'none';});}
function csvCell(v){return '"'+String(v??'').replace(/"/g,'""').replace(/\\r?\\n/g,' ')+'"';}
function exportSection(sec){
  const filename=sec.dataset.csv||'report.csv';
  const ths=[...sec.querySelectorAll('thead th')].map(th=>csvCell(th.textContent));
  const trs=[...sec.querySelectorAll('tbody tr')].filter(tr=>tr.style.display!=='none'&&!tr.querySelector('td.empty'));
  if(!trs.length)return false;
  const lines=[ths.join(','),...trs.map(tr=>[...tr.querySelectorAll('td')].map(td=>csvCell(td.textContent)).join(','))];
  const blob=new Blob(['\\uFEFF'+lines.join('\\r\\n')],{type:'text/csv;charset=utf-8'});
  const u=URL.createObjectURL(blob);const a=document.createElement('a');a.href=u;a.download=filename;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(u),5000);
  return true;
}
function downloadSectionCsv(btn){exportSection(btn.closest('.report-section'));}
function downloadAllCsvs(){
  const secs=[...document.querySelectorAll('.report-section')].filter(s=>Number(s.dataset.count||0)>0);
  secs.forEach((s,i)=>setTimeout(()=>exportSection(s),i*350));
}
</script>
</body></html>`;

  const outPath = path.join(batchOutDir, `MNS_${label}_Consolidated_Report_${date}.html`);
  fs.writeFileSync(outPath, html, "utf8");
  console.log(`\n[CONSOLIDATED HTML REPORT] ${outPath}`);

  const xlsxPath = await exportConsolidatedExcel({
    label,
    date,
    batchOutDir,
    categoryRows,
    allProductIssues,
    allAiVisualIssues,
    allFilterIssues,
    all401,
    allCcIssues,
    allCmpIssues,
    allCountRows,
    allUncaptured,
    allZeroRows,
    runtimeErrors,
  });

  // Generate interactive dashboard
  const dashboardHtml = generateDashboardHtml(categoryRows, { label, date });
  const dashboardPath = path.join(batchOutDir, `MNS_${label}_Dashboard_${date}.html`);
  saveDashboard(dashboardHtml, dashboardPath);

  return { htmlPath: outPath, xlsxPath, dashboardPath };
}

async function runBatch(browser, label, urls, validatorSource, opts) {
  const startedAt = new Date().toISOString();
  const stamp = startedAt.replace(/[:.]/g, "-").slice(0, 19);
  const batchOutDir = path.join(opts.outDir, `${label}_${stamp}`);
  fs.mkdirSync(batchOutDir, { recursive: true });

  const targetList = opts.limit > 0 ? urls.slice(0, opts.limit) : urls;
  const results = [];
  const sharedPdpCache = loadWarmPdpCache(24);
  const approvedRules = getApprovedRulesMap();
  console.log(`[SQLite] Warm PDP cache entries: ${sharedPdpCache.size} | Approved custom rules: ${Object.keys(approvedRules).length}`);
  if (opts.useAi && isAiConfigured()) {
    console.log("[AI] Verification enabled (runs ONLY on MISMATCH/UNRESOLVED items and Home/Offers/Christmas categories).");
  } else {
    console.log("[AI] Disabled or no API key set in .env (deterministic rules only).");
  }
  const check401 = createCached401Checker();
  let cursor = 0;
  let wafBlocked = false;

  async function worker(workerId, list, resultMap) {
    const userAgent = USER_AGENTS[workerId % USER_AGENTS.length];
    let context = await setupFastContext(browser, userAgent);
    let pagesInContext = 0;
    try {
      while (cursor < list.length) {
        if (pagesInContext >= 20) {
          await Promise.race([context.close().catch(() => { }), new Promise(r => setTimeout(r, 5000))]);
          context = await setupFastContext(browser, userAgent);
          pagesInContext = 0;
        }
        const url = list[cursor++];
        pagesInContext++;
        try {
          const r = await runSingleUrl(context, url, validatorSource, opts, batchOutDir, sharedPdpCache, check401, approvedRules, workerId);
          resultMap.set(url, r);
          // Don't stop entire batch on single WAF block - continue with other URLs
          if (r.blocked) {
            console.warn(`[SKIPPED] ${url} was blocked, continuing with remaining URLs...`);
          }
        } catch (err) {
          console.error(`[FAILED] ${url}:`, err?.message || err);
          resultMap.set(url, { url, error: err?.message || String(err) });
          await Promise.race([context.close().catch(() => { }), new Promise(r => setTimeout(r, 5000))]);
          context = await setupFastContext(browser, userAgent);
          pagesInContext = 0;
        }
      }
    } finally {
      await Promise.race([context.close().catch(() => { }), new Promise(r => setTimeout(r, 5000))]);
    }
  }

  const resultMap = new Map();
  await Promise.all(
    Array.from({ length: Math.min(opts.concurrency, targetList.length) }, (_, i) => worker(i, targetList, resultMap))
  );

  // Automatic retry pass for transient timeouts/crashes so no subcategories are missed
  for (let retryRound = 1; retryRound <= 2; retryRound++) {
    const failedUrls = targetList.filter(u => {
      const r = resultMap.get(u);
      return !r || (r.error && !r.skipped && !r.blocked);
    });
    if (!failedUrls.length) break;
    console.log(`\n=== Retry pass ${retryRound}: recovering ${failedUrls.length} failed/timed-out URL(s) ===`);
    cursor = 0;
    const retryWorkers = Math.min(2, failedUrls.length);
    await Promise.all(
      Array.from({ length: retryWorkers }, (_, i) => worker(i, failedUrls, resultMap))
    );
  }

  for (const u of targetList) {
    if (resultMap.has(u)) results.push(resultMap.get(u));
  }

  const summaryPath = path.join(batchOutDir, "_BATCH_SUMMARY.json");
  fs.writeFileSync(summaryPath, JSON.stringify(results.map(({ datasets, ...rest }) => rest), null, 2), "utf8");
  const { htmlPath } = await generateConsolidatedHtmlReport(label, results, batchOutDir, opts);
  try {
    const runId = saveRunSummary({
      country: label,
      startedAt,
      finishedAt: new Date().toISOString(),
      results,
      reportPath: htmlPath,
    });
    console.log(`[SQLite] Saved run #${runId} to mns_validator.sqlite`);
  } catch (dbErr) {
    console.warn("[SQLite] Failed to save run summary:", dbErr.message);
  }
  console.log(`\n=== ${label} SUMMARY (saved to ${summaryPath}) ===`);
  console.table(results.map(r => ({
    url: r.url,
    department: r.department || "",
    plp: r.plp || "",
    market: r.market || "",
    uniqueIds: r.uniqueIds ?? "",
    mismatches: r.mismatches ?? "",
    http401: r.http401 ?? "",
    elapsedSec: r.elapsedSec || "",
    error: r.error || "None",
  })));
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(SCRIPT_PATH)) {
    console.error("Could not find validator script at:", SCRIPT_PATH);
    process.exit(1);
  }

  const countries = loadCountries();
  let selectedCountries = [];

  if (opts.country) {
    selectedCountries = resolveCountrySelection(opts.country, countries);
  } else if (!opts.urls.length) {
    selectedCountries = await promptForCountry(countries);
    if (!selectedCountries.length) {
      console.log("No country selected. Exiting.");
      process.exit(0);
    }
  }

  const validatorSource = fs.readFileSync(SCRIPT_PATH, "utf8");
  const browser = await chromium.launch({
    channel: "chrome",
    headless: !opts.headed,
    args: ["--disable-blink-features=AutomationControlled", "--disable-gpu", "--js-flags=--max-old-space-size=4096"],
  });

  // Initialize async worker pool if enabled
  if (opts.asyncWorkers) {
    initWorkerPool({
      concurrency: opts.workerConcurrency,
      market: selectedCountries.length > 0 ? selectedCountries[0][0] : "FR",
      useAi: opts.useAi,
      useVision: true,
    });
    console.log(`[Main] Initialized async worker pool with ${opts.workerConcurrency} workers`);
  }

  try {
    if (selectedCountries.length) {
      for (const [code, countryUrl] of selectedCountries) {
        const urls = await discoverCountryPlps(browser, code, countryUrl);
        if (!urls.length) {
          console.warn(`[${code}] No category/subcategory URLs discovered from ${countryUrl}`);
          continue;
        }
        await runBatch(browser, code, urls, validatorSource, opts);
      }
    } else {
      await runBatch(browser, "CUSTOM_URLS", opts.urls, validatorSource, opts);
    }

    // Two-phase mode: Run Phase 2 validation after collection
    if (opts.twoPhase && (opts.phase === "validate" || opts.phase === "both")) {
      console.log("\n=== Phase 2: Validating Collected Products ===");
      const validationResults = await validateCollectedProducts({
        market: selectedCountries.length > 0 ? selectedCountries[0][0] : "FR",
        useAi: opts.useAi,
        useVision: true,
      });

      const stats = getValidationStats();
      console.log("\n=== Validation Statistics ===");
      console.log(`Total: ${stats.total}`);
      console.log(`Match: ${stats.match}`);
      console.log(`Mismatch: ${stats.mismatch}`);
      console.log(`Uncertain: ${stats.uncertain}`);
      console.log(`Pending: ${stats.pending}`);

      // Print comprehensive statistics
      printStatsSummary();
    }
  } finally {
    // Stop async workers if running
    if (opts.asyncWorkers) {
      await destroyWorkerPool();
    }
    await browser.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
