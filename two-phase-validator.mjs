/**
 * Two-Phase Validator Architecture
 * 
 * Phase 1 (Collection): Crawl PLPs and collect product data
 * Phase 2 (Validation): Validate collected products using rule engine + AI
 * 
 * Benefits:
 * - Collection and validation can run in parallel
 * - Validation can be re-run without re-crawling
 * - Better error handling and retry logic
 * - Supports incremental updates
 */

import fs from "node:fs";
import path from "node:path";
import { getDb, saveProductCacheEntry, batchSaveProductCache, loadProductCacheEntry } from "./db.mjs";
import { batchValidateProductsSmart, validateNonApparelCategorySmart } from "./smart-validator.mjs";

const COLLECTION_OUTPUT_DIR = path.resolve(process.cwd(), "collected_data");

/**
 * Phase 1: Collect product data from PLPs
 * 
 * This function is called from the in-page validator during PLP crawling.
 * It saves raw product data to the database for later validation.
 */
export function saveCollectedProducts(products, department, subcategory, market, url) {
  const database = getDb();

  // Ensure collection output directory exists
  if (!fs.existsSync(COLLECTION_OUTPUT_DIR)) {
    fs.mkdirSync(COLLECTION_OUTPUT_DIR, { recursive: true });
  }

  // Save to database
  const now = new Date().toISOString();
  const stmt = database.prepare(`
    INSERT INTO product_cache (product_id, product_name, description, image_url, department, subcategory, validation_status, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(product_id) DO UPDATE SET
      product_name = excluded.product_name,
      description = excluded.description,
      image_url = excluded.image_url,
      department = excluded.department,
      subcategory = excluded.subcategory,
      updated_at = excluded.updated_at
  `);

  for (const product of products) {
    if (!product || !product.productID) continue;
    stmt.run(
      product.productID,
      product.productName || "",
      product.description || "",
      product.imageUrl || "",
      department,
      subcategory,
      "PENDING", // Not yet validated
      now
    );
  }

  console.log(`[Phase 1 Collection] Saved ${products.length} products for ${department} > ${subcategory}`);

  // Also save to JSON file for backup
  const filename = `${department}_${subcategory.replace(/\s+/g, "_")}_${Date.now()}.json`;
  const filepath = path.join(COLLECTION_OUTPUT_DIR, filename);
  fs.writeFileSync(filepath, JSON.stringify({
    market,
    department,
    subcategory,
    url,
    collectedAt: now,
    products,
  }, null, 2), "utf8");

  return filepath;
}

/**
 * Phase 2: Validate collected products
 * 
 * This function loads products from the database and validates them.
 */
export async function validateCollectedProducts(options = {}) {
  const { market = "FR", useAi = true, useVision = true, batchMode = true } = options;

  console.log(`[Phase 2 Validation] Starting validation of collected products`);

  const database = getDb();

  // Load all pending products
  const rows = database
    .prepare("SELECT * FROM product_cache WHERE validation_status = 'PENDING'")
    .all();

  console.log(`[Phase 2 Validation] Found ${rows.length} pending products to validate`);

  if (rows.length === 0) {
    console.log(`[Phase 2 Validation] No pending products found`);
    return { total: 0, validated: 0, failed: 0 };
  }

  // Group products by department and subcategory
  const grouped = new Map();
  for (const row of rows) {
    const key = `${row.department}|${row.subcategory}`;
    if (!grouped.has(key)) {
      grouped.set(key, []);
    }
    grouped.get(key).push({
      productID: row.product_id,
      productName: row.product_name,
      description: row.description,
      imageUrl: row.image_url,
      department: row.department,
      subcategory: row.subcategory,
    });
  }

  console.log(`[Phase 2 Validation] Products grouped into ${grouped.size} categories`);

  // Validate each group
  let totalValidated = 0;
  let totalFailed = 0;

  for (const [key, products] of grouped.entries()) {
    const [department, subcategory] = key.split("|");

    console.log(`[Phase 2 Validation] Validating ${products.length} products in ${department} > ${subcategory}`);

    try {
      // Check if this is a non-apparel category
      const isNonApparel = ["home", "christmas", "clearance", "offers"].includes(department.toLowerCase());

      let results;
      if (isNonApparel) {
        const { results: r } = await validateNonApparelCategorySmart(products, department, subcategory, market, {
          useAi,
          useCache: true,
        });
        results = r;
      } else {
        const { results: r } = await batchValidateProductsSmart(products, department, subcategory, market, {
          useAi,
          useCache: true,
          useVision,
          autoDiscoverRules: true,
        });
        results = r;
      }

      // Update validation status in database
      const updateStmt = database.prepare(`
        UPDATE product_cache
        SET validation_status = ?,
            rule_engine_result = ?,
            ai_result = ?,
            updated_at = ?
        WHERE product_id = ?
      `);

      const now = new Date().toISOString();
      for (const result of results) {
        updateStmt.run(
          result.validationStatus,
          result.ruleEngineResult ? JSON.stringify(result.ruleEngineResult) : null,
          result.aiResult ? JSON.stringify(result.aiResult) : null,
          now,
          result.productID
        );
      }

      totalValidated += results.length;
      console.log(`[Phase 2 Validation] Validated ${results.length} products in ${department} > ${subcategory}`);
    } catch (err) {
      console.error(`[Phase 2 Validation] Failed to validate ${department} > ${subcategory}:`, err.message);
      totalFailed += products.length;
    }
  }

  console.log(`[Phase 2 Validation] Complete: ${totalValidated} validated, ${totalFailed} failed`);

  return {
    total: rows.length,
    validated: totalValidated,
    failed: totalFailed,
  };
}

/**
 * Get validation statistics
 */
export function getValidationStats() {
  const database = getDb();

  const stats = database.prepare(`
    SELECT
      COUNT(*) as total,
      SUM(CASE WHEN validation_status = 'MATCH' THEN 1 ELSE 0 END) as match,
      SUM(CASE WHEN validation_status = 'MISMATCH' THEN 1 ELSE 0 END) as mismatch,
      SUM(CASE WHEN validation_status = 'UNCERTAIN' THEN 1 ELSE 0 END) as uncertain,
      SUM(CASE WHEN validation_status = 'PENDING' THEN 1 ELSE 0 END) as pending
    FROM product_cache
  `).get();

  return stats;
}

/**
 * Clear collected data (for testing or re-crawling)
 */
export function clearCollectedData() {
  const database = getDb();
  database.prepare("DELETE FROM product_cache").run();
  console.log(`[Phase 1 Collection] Cleared all collected data`);
}

/**
 * Export collected products to JSON
 */
export function exportCollectedData(outputPath) {
  const database = getDb();
  const rows = database.prepare("SELECT * FROM product_cache").all();

  const data = rows.map(row => ({
    productID: row.product_id,
    productName: row.product_name,
    description: row.description,
    imageUrl: row.image_url,
    department: row.department,
    subcategory: row.subcategory,
    validationStatus: row.validation_status,
    ruleEngineResult: row.rule_engine_result ? JSON.parse(row.rule_engine_result) : null,
    aiResult: row.ai_result ? JSON.parse(row.ai_result) : null,
    updatedAt: row.updated_at,
  }));

  const outputPathResolved = outputPath || path.join(COLLECTION_OUTPUT_DIR, `export_${Date.now()}.json`);
  fs.writeFileSync(outputPathResolved, JSON.stringify(data, null, 2), "utf8");

  console.log(`[Phase 1 Collection] Exported ${data.length} products to ${outputPathResolved}`);

  return outputPathResolved;
}
