/**
 * Automatic Subcategory Discovery
 * 
 * This module automatically discovers new subcategories and generates rules using AI.
 * 
 * Flow:
 * 1. Detect when a subcategory has no rule
 * 2. Sample 15-20 products from that subcategory
 * 3. Use AI to generate a draft rule
 * 4. Save draft rule to database (status: PENDING)
 * 5. Human reviews and approves/rejects
 * 6. Approved rules are automatically applied
 */

import { generateDraftRuleWithAI } from "./ai-verifier.mjs";
import { saveDraftRule, getApprovedRulesMap, getDb } from "./db.mjs";
import { loadRulesFromScript, clearRuleCache } from "./rule-engine.mjs";

const DISCOVERY_SAMPLE_SIZE = 15;
const MIN_PRODUCTS_FOR_DISCOVERY = 5;

/**
 * Check if a subcategory needs rule discovery
 */
export function needsRuleDiscovery(department, subcategory, approvedRules) {
  const { RULES } = loadRulesFromScript();

  // Check if there's an approved rule
  if (approvedRules[department] && approvedRules[department][subcategory]) {
    return false;
  }

  // Check if there's a hardcoded rule
  if (RULES[department] && RULES[department][subcategory]) {
    return false;
  }

  // No rule found, needs discovery
  return true;
}

/**
 * Perform automatic subcategory discovery
 * 
 * @param {string} market - Market (e.g., "FR")
 * @param {string} department - Department
 * @param {string} subcategory - Subcategory
 * @param {string} url - URL of the subcategory
 * @param {Array} products - Sample products from the subcategory
 * 
 * @returns {Object} - { success: boolean, draftRule: Object, rationale: string }
 */
export async function discoverSubcategoryRule(market, department, subcategory, url, products) {
  if (!products || products.length < MIN_PRODUCTS_FOR_DISCOVERY) {
    console.log(`[Subcategory Discovery] Not enough products for discovery (${products.length} < ${MIN_PRODUCTS_FOR_DISCOVERY})`);
    return { success: false, reason: "Not enough products" };
  }

  const { TYPES } = loadRulesFromScript();
  const knownTypes = Object.keys(TYPES);

  // Sample products for AI analysis
  const sampleProducts = products.slice(0, DISCOVERY_SAMPLE_SIZE);

  console.log(`[Subcategory Discovery] Generating draft rule for ${department} > ${subcategory} using ${sampleProducts.length} sample products`);

  try {
    const draft = await generateDraftRuleWithAI({
      market,
      department,
      subcategory,
      url,
      sampleProducts,
      knownTypes,
    });

    if (!draft) {
      console.warn(`[Subcategory Discovery] Failed to generate draft rule for ${department} > ${subcategory}`);
      return { success: false, reason: "AI failed to generate rule" };
    }

    // Save draft rule to database
    saveDraftRule({
      market,
      department,
      subcategory,
      url,
      draftRule: draft.draftRule,
      rationale: draft.rationale,
    });

    console.log(`[Subcategory Discovery] Draft rule saved for ${department} > ${subcategory} -> pending-rules.json`);
    console.log(`[Subcategory Discovery] Rationale: ${draft.rationale}`);

    return {
      success: true,
      draftRule: draft.draftRule,
      rationale: draft.rationale,
    };
  } catch (err) {
    console.error(`[Subcategory Discovery] Error discovering rule for ${department} > ${subcategory}:`, err.message);
    return { success: false, reason: err.message };
  }
}

/**
 * Batch discover rules for multiple subcategories
 *
 * @param {Array} discoveries - Array of { market, department, subcategory, url, products }
 * @param {Object} options - Options { autoApprove: boolean }
 *
 * @returns {Object} - { total: number, successful: number, failed: number, results: Array }
 */
export async function batchDiscoverSubcategoryRules(discoveries, options = {}) {
  const { autoApprove = true } = options; // Default to auto-approve

  console.log(`[Subcategory Discovery] Starting batch discovery for ${discoveries.length} subcategories (auto-approve: ${autoApprove})`);

  const results = [];
  let successful = 0;
  let failed = 0;

  for (const discovery of discoveries) {
    const { market, department, subcategory, url, products } = discovery;

    const result = await discoverSubcategoryRule(market, department, subcategory, url, products);
    results.push({
      department,
      subcategory,
      ...result,
    });

    if (result.success) {
      successful++;
      // Auto-approve if enabled and rule looks reasonable
      if (autoApprove && result.draftRule) {
        // Check if rule is reasonable (has allow/deny keywords, not just acceptAny)
        const hasAllow = result.draftRule.allow && result.draftRule.allow.length > 0;
        const hasDeny = result.draftRule.deny && result.draftRule.deny.length > 0;
        const isAcceptAny = result.draftRule.acceptAny === true;

        if ((hasAllow || hasDeny) && !isAcceptAny) {
          console.log(`[Subcategory Discovery] Auto-approving rule for ${department} > ${subcategory}`);
          approveRule(department, subcategory);
          // Clear rule engine cache so the new rule is loaded
          clearRuleCache();
        } else if (isAcceptAny) {
          console.log(`[Subcategory Discovery] Skipping auto-approval for ${department} > ${subcategory} (rule has acceptAny, requires manual review)`);
        }
      }
    } else {
      failed++;
    }
  }

  console.log(`[Subcategory Discovery] Batch complete: ${successful} successful, ${failed} failed`);

  return {
    total: discoveries.length,
    successful,
    failed,
    results,
  };
}

/**
 * Get pending rules for review
 */
export function getPendingRules() {
  const database = getDb();
  const rows = database
    .prepare("SELECT market, department, subcategory, url, draft_rule_json, rationale, status, created_at FROM draft_rules WHERE status = 'PENDING' ORDER BY created_at DESC")
    .all();

  return rows.map(r => ({
    ...r,
    draftRule: JSON.parse(r.draft_rule_json),
  }));
}

/**
 * Approve a pending rule
 */
export function approveRule(department, subcategory) {
  const database = getDb();
  database
    .prepare("UPDATE draft_rules SET status = 'APPROVED' WHERE department = ? AND subcategory = ?")
    .run(department, subcategory);

  console.log(`[Subcategory Discovery] Approved rule for ${department} > ${subcategory}`);
}

/**
 * Reject a pending rule
 */
export function rejectRule(department, subcategory) {
  const database = getDb();
  database
    .prepare("UPDATE draft_rules SET status = 'REJECTED' WHERE department = ? AND subcategory = ?")
    .run(department, subcategory);

  console.log(`[Subcategory Discovery] Rejected rule for ${department} > ${subcategory}`);
}
