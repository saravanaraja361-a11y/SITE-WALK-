import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const DB_PATH = path.resolve(process.cwd(), "mns_validator.sqlite");
const PENDING_RULES_PATH = path.resolve(process.cwd(), "pending-rules.json");

let db = null;

export function getDb() {
  if (db) return db;
  db = new DatabaseSync(DB_PATH);
  db.exec(`
    CREATE TABLE IF NOT EXISTS runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      country TEXT NOT NULL,
      started_at TEXT NOT NULL,
      finished_at TEXT NOT NULL,
      categories_total INTEGER DEFAULT 0,
      categories_scanned INTEGER DEFAULT 0,
      mismatches_total INTEGER DEFAULT 0,
      http401_total INTEGER DEFAULT 0,
      waf_blocked INTEGER DEFAULT 0,
      report_path TEXT
    );
    CREATE TABLE IF NOT EXISTS category_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id INTEGER NOT NULL,
      department TEXT,
      subcategory TEXT,
      market TEXT,
      url TEXT,
      status TEXT,
      displayed_count INTEGER,
      unique_ids INTEGER,
      mismatches INTEGER DEFAULT 0,
      http401 INTEGER DEFAULT 0,
      elapsed_sec REAL,
      error TEXT
    );
    CREATE TABLE IF NOT EXISTS pdp_cache (
      product_id TEXT PRIMARY KEY,
      ok INTEGER NOT NULL,
      http_status INTEGER,
      cleaned_desc TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS draft_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      market TEXT,
      department TEXT NOT NULL,
      subcategory TEXT NOT NULL,
      url TEXT,
      draft_rule_json TEXT NOT NULL,
      rationale TEXT,
      status TEXT NOT NULL DEFAULT 'PENDING',
      created_at TEXT NOT NULL,
      UNIQUE(department, subcategory)
    );
    CREATE TABLE IF NOT EXISTS product_cache (
      product_id TEXT PRIMARY KEY,
      product_name TEXT NOT NULL,
      description TEXT,
      image_url TEXT,
      product_type TEXT,
      category_hint TEXT,
      department TEXT,
      subcategory TEXT,
      validation_status TEXT,
      rule_engine_result TEXT,
      ai_result TEXT,
      updated_at TEXT NOT NULL,
      UNIQUE(product_id)
    );
  `);
  return db;
}

export function loadWarmPdpCache(maxAgeHours = 24) {
  const database = getDb();
  const cutoff = new Date(Date.now() - maxAgeHours * 3600 * 1000).toISOString();
  const rows = database
    .prepare("SELECT product_id, ok, http_status, cleaned_desc FROM pdp_cache WHERE updated_at >= ?")
    .all(cutoff);
  const map = new Map();
  for (const r of rows) {
    map.set(r.product_id, {
      ok: Boolean(r.ok),
      status: r.http_status,
      cleaned: r.cleaned_desc || "",
    });
  }
  return map;
}

export function savePdpCacheEntry(productId, entry) {
  if (!productId || !entry) return;
  const database = getDb();
  database
    .prepare(`
      INSERT INTO pdp_cache (product_id, ok, http_status, cleaned_desc, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(product_id) DO UPDATE SET
        ok = excluded.ok,
        http_status = excluded.http_status,
        cleaned_desc = excluded.cleaned_desc,
        updated_at = excluded.updated_at
    `)
    .run(productId, entry.ok ? 1 : 0, entry.status ?? null, entry.cleaned || "", new Date().toISOString());
}

export function saveRunSummary({ country, startedAt, finishedAt, results, reportPath }) {
  const database = getDb();
  const scanned = results.filter(r => !r.skipped && !r.blocked && !r.error).length;
  const mismatches = results.reduce((s, r) => s + (r.mismatches || 0), 0);
  const http401 = results.reduce((s, r) => s + (r.http401 || 0), 0);
  const wafBlocked = results.some(r => r.blocked) ? 1 : 0;

  const info = database
    .prepare(`
      INSERT INTO runs (country, started_at, finished_at, categories_total, categories_scanned, mismatches_total, http401_total, waf_blocked, report_path)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(country, startedAt, finishedAt, results.length, scanned, mismatches, http401, wafBlocked, reportPath || "");

  const runId = Number(info.lastInsertRowid);
  const insertCat = database.prepare(`
    INSERT INTO category_results (run_id, department, subcategory, market, url, status, displayed_count, unique_ids, mismatches, http401, elapsed_sec, error)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const r of results) {
    const status = r.blocked ? "WAF_BLOCKED" : r.skipped ? "SKIPPED" : r.error ? "ERROR" : (r.mismatches || r.http401 ? "ISSUES" : "PASS");
    insertCat.run(
      runId,
      r.department || "",
      r.plp || "",
      r.market || country,
      r.url || "",
      status,
      r.expected ?? null,
      r.uniqueIds ?? null,
      r.mismatches ?? 0,
      r.http401 ?? 0,
      r.elapsedSec ? Number(r.elapsedSec) : null,
      r.error || null
    );
  }
  return runId;
}

export function saveDraftRule({ market, department, subcategory, url, draftRule, rationale }) {
  const database = getDb();
  const now = new Date().toISOString();
  database
    .prepare(`
      INSERT INTO draft_rules (market, department, subcategory, url, draft_rule_json, rationale, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?)
      ON CONFLICT(department, subcategory) DO UPDATE SET
        draft_rule_json = excluded.draft_rule_json,
        rationale = excluded.rationale,
        url = excluded.url,
        created_at = excluded.created_at
      WHERE draft_rules.status = 'PENDING'
    `)
    .run(market || "", department, subcategory, url || "", JSON.stringify(draftRule), rationale || "", now);

  // Also sync pending rules to pending-rules.json for easy human review/approval
  const pending = database
    .prepare("SELECT market, department, subcategory, url, draft_rule_json, rationale, status, created_at FROM draft_rules ORDER BY created_at DESC")
    .all()
    .map(r => ({
      ...r,
      draftRule: JSON.parse(r.draft_rule_json),
    }));
  fs.writeFileSync(PENDING_RULES_PATH, JSON.stringify(pending, null, 2), "utf8");
}

export function getApprovedRulesMap() {
  const database = getDb();
  const rows = database
    .prepare("SELECT department, subcategory, draft_rule_json FROM draft_rules WHERE status = 'APPROVED'")
    .all();
  const out = {};
  for (const r of rows) {
    if (!out[r.department]) out[r.department] = {};
    try {
      out[r.department][r.subcategory] = JSON.parse(r.draft_rule_json);
    } catch {}
  }
  return out;
}

export function saveProductCacheEntry(product) {
  if (!product || !product.productID) return;
  const database = getDb();
  database
    .prepare(`
      INSERT INTO product_cache (product_id, product_name, description, image_url, product_type, category_hint, department, subcategory, validation_status, rule_engine_result, ai_result, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(product_id) DO UPDATE SET
        product_name = excluded.product_name,
        description = excluded.description,
        image_url = excluded.image_url,
        product_type = excluded.product_type,
        category_hint = excluded.category_hint,
        department = excluded.department,
        subcategory = excluded.subcategory,
        validation_status = excluded.validation_status,
        rule_engine_result = excluded.rule_engine_result,
        ai_result = excluded.ai_result,
        updated_at = excluded.updated_at
    `)
    .run(
      product.productID,
      product.productName || "",
      product.description || "",
      product.imageUrl || "",
      product.productType || "",
      product.categoryHint || "",
      product.department || "",
      product.subcategory || "",
      product.validationStatus || "",
      product.ruleEngineResult ? JSON.stringify(product.ruleEngineResult) : "",
      product.aiResult ? JSON.stringify(product.aiResult) : "",
      new Date().toISOString()
    );
}

export function loadProductCacheEntry(productId) {
  if (!productId) return null;
  const database = getDb();
  const row = database
    .prepare("SELECT * FROM product_cache WHERE product_id = ?")
    .get(productId);
  if (!row) return null;
  return {
    productID: row.product_id,
    productName: row.product_name,
    description: row.description,
    imageUrl: row.image_url,
    productType: row.product_type,
    categoryHint: row.category_hint,
    department: row.department,
    subcategory: row.subcategory,
    validationStatus: row.validation_status,
    ruleEngineResult: row.rule_engine_result ? JSON.parse(row.rule_engine_result) : null,
    aiResult: row.ai_result ? JSON.parse(row.ai_result) : null,
    updatedAt: row.updated_at,
  };
}

export function batchSaveProductCache(products) {
  const database = getDb();
  const stmt = database.prepare(`
    INSERT INTO product_cache (product_id, product_name, description, image_url, product_type, category_hint, department, subcategory, validation_status, rule_engine_result, ai_result, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(product_id) DO UPDATE SET
      product_name = excluded.product_name,
      description = excluded.description,
      image_url = excluded.image_url,
      product_type = excluded.product_type,
      category_hint = excluded.category_hint,
      department = excluded.department,
      subcategory = excluded.subcategory,
      validation_status = excluded.validation_status,
      rule_engine_result = excluded.rule_engine_result,
      ai_result = excluded.ai_result,
      updated_at = excluded.updated_at
  `);
  
  const now = new Date().toISOString();
  for (const product of products) {
    if (!product || !product.productID) continue;
    stmt.run(
      product.productID,
      product.productName || "",
      product.description || "",
      product.imageUrl || "",
      product.productType || "",
      product.categoryHint || "",
      product.department || "",
      product.subcategory || "",
      product.validationStatus || "",
      product.ruleEngineResult ? JSON.stringify(product.ruleEngineResult) : "",
      product.aiResult ? JSON.stringify(product.aiResult) : "",
      now
    );
  }
}
