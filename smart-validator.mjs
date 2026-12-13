/**
 * Smart Validator - Integrates Rule Engine with AI
 * 
 * This module implements the two-phase validation:
 * Phase 1: Rule Engine (deterministic, fast)
 * Phase 2: AI (only for MISMATCH/UNCERTAIN products)
 * 
 * Expected coverage: 90% by rule engine, 10% by AI
 */

import { validateWithRuleEngine, batchValidateWithRuleEngine, clearRuleCache } from "./rule-engine.mjs";
import { verifyMismatchesWithAI, validateNonApparelCategoryWithAI } from "./ai-verifier.mjs";
import { loadProductCacheEntry, saveProductCacheEntry, batchSaveProductCache, getApprovedRulesMap } from "./db.mjs";
import { needsRuleDiscovery, discoverSubcategoryRule, approveRule } from "./subcategory-discovery.mjs";

/**
 * Validate a single product using smart validation
 * 
 * @param {Object} product - Product object
 * @param {string} department - Department
 * @param {string} subcategory - Subcategory
 * @param {string} market - Market (e.g., "FR")
 * @param {Object} options - Options { useAi: boolean, useCache: boolean }
 * 
 * @returns {Object} - Validation result with status and source
 */
export async function validateProductSmart(product, department, subcategory, market, options = {}) {
  const { useAi = true, useCache = true } = options;

  // Check cache first
  if (useCache) {
    const cached = loadProductCacheEntry(product.productID);
    if (cached && cached.validationStatus) {
      // Return cached result if it's recent (within 24 hours)
      const cacheAge = Date.now() - new Date(cached.updatedAt).getTime();
      if (cacheAge < 24 * 60 * 60 * 1000) {
        return {
          ...cached,
          source: "cache",
        };
      }
    }
  }

  // Load approved rules
  const approvedRules = getApprovedRulesMap();

  // Phase 1: Rule Engine
  const ruleResult = validateWithRuleEngine(product, department, subcategory, approvedRules);

  // If MATCH, no AI needed
  if (ruleResult.status === "MATCH") {
    const result = {
      productID: product.productID,
      productName: product.productName,
      validationStatus: "MATCH",
      ruleEngineResult: ruleResult,
      aiResult: null,
      source: "rule-engine",
      reason: ruleResult.reason,
    };

    // Save to cache
    if (useCache) {
      saveProductCacheEntry({
        ...product,
        ...result,
        department,
        subcategory,
      });
    }

    return result;
  }

  // Phase 2: AI for MISMATCH or UNCERTAIN (user requirement)
  if (useAi) {
    try {
      const aiResults = await verifyMismatchesWithAI({
        market,
        department,
        subcategory,
        items: [product],
      });

      const aiResult = aiResults.get(product.productID);
      const finalStatus = aiResult?.aiVisualStatus === "MATCH" ? "MATCH" : "MISMATCH";

      const result = {
        productID: product.productID,
        productName: product.productName,
        validationStatus: finalStatus,
        ruleEngineResult: ruleResult,
        aiResult: aiResult || null,
        source: "ai",
        reason: aiResult?.aiVisualReason || ruleResult.reason,
      };

      // Save to cache
      if (useCache) {
        saveProductCacheEntry({
          ...product,
          ...result,
          department,
          subcategory,
        });
      }

      return result;
    } catch (err) {
      console.error(`[Smart Validator] AI validation failed for ${product.productID}:`, err.message);
      // Fall back to rule engine result
      const result = {
        productID: product.productID,
        productName: product.productName,
        validationStatus: ruleResult.status === "UNCERTAIN" ? "UNCERTAIN" : "MISMATCH",
        ruleEngineResult: ruleResult,
        aiResult: null,
        source: "rule-engine-fallback",
        reason: ruleResult.reason,
      };

      if (useCache) {
        saveProductCacheEntry({
          ...product,
          ...result,
          department,
          subcategory,
        });
      }

      return result;
    }
  }

  // AI disabled, return rule engine result
  const result = {
    productID: product.productID,
    productName: product.productName,
    validationStatus: ruleResult.status === "UNCERTAIN" ? "UNCERTAIN" : "MISMATCH",
    ruleEngineResult: ruleResult,
    aiResult: null,
    source: "rule-engine",
    reason: ruleResult.reason,
  };

  if (useCache) {
    saveProductCacheEntry({
      ...product,
      ...result,
      department,
      subcategory,
    });
  }

  return result;
}

/**
 * Batch validate products using smart validation
 * 
 * @param {Array} products - Array of product objects
 * @param {string} department - Department
 * @param {string} subcategory - Subcategory
 * @param {string} market - Market (e.g., "FR")
 * @param {Object} options - Options { useAi: boolean, useCache: boolean, useVision: boolean }
 * 
 * @returns {Object} - { results: Array, stats: Object }
 */
export async function batchValidateProductsSmart(products, department, subcategory, market, options = {}) {
  const { useAi = true, useCache = true, useVision = true, autoDiscoverRules = true } = options;

  console.log(`[Smart Validator] Starting batch validation for ${products.length} products in ${department} > ${subcategory}`);

  // Load approved rules
  const approvedRules = getApprovedRulesMap();

  // Check if this subcategory needs rule discovery
  if (autoDiscoverRules && needsRuleDiscovery(department, subcategory, approvedRules)) {
    console.log(`[Smart Validator] No rule found for ${department} > ${subcategory}, triggering automatic discovery with auto-approval`);

    // Trigger rule discovery in the background (don't block validation)
    discoverSubcategoryRule(market, department, subcategory, null, products)
      .then(result => {
        if (result.success) {
          console.log(`[Smart Validator] Discovered rule for ${department} > ${subcategory}:`, result.draftRule);

          // Auto-approve if rule looks reasonable
          const hasAllow = result.draftRule.allow && result.draftRule.allow.length > 0;
          const hasDeny = result.draftRule.deny && result.draftRule.deny.length > 0;
          const isAcceptAny = result.draftRule.acceptAny === true;

          if ((hasAllow || hasDeny) && !isAcceptAny) {
            console.log(`[Smart Validator] Auto-approving rule for ${department} > ${subcategory}`);
            approveRule(department, subcategory);
            // Clear rule engine cache so the new rule is loaded
            clearRuleCache();
          } else if (isAcceptAny) {
            console.log(`[Smart Validator] Skipping auto-approval for ${department} > ${subcategory} (rule has acceptAny, requires manual review)`);
          }
        }
      })
      .catch(err => {
        console.error(`[Smart Validator] Rule discovery failed for ${department} > ${subcategory}:`, err.message);
      });
  }

  // Phase 1: Rule Engine (all products)
  const { matched, uncertain } = batchValidateWithRuleEngine(products, department, subcategory, approvedRules);

  console.log(`[Smart Validator] Rule engine: ${matched.length} MATCH, ${uncertain.length} MISMATCH/UNCERTAIN (${((matched.length / products.length) * 100).toFixed(1)}% coverage)`);

  // Prepare results
  const results = new Map();

  // Add matched products (no AI needed, no image fetch)
  for (const { product, result } of matched) {
    const validationResult = {
      productID: product.productID,
      productName: product.productName,
      validationStatus: "MATCH",
      ruleEngineResult: result,
      aiResult: null,
      source: "rule-engine",
      reason: result.reason,
    };
    results.set(product.productID, validationResult);

    // Save to cache
    if (useCache) {
      saveProductCacheEntry({
        ...product,
        ...validationResult,
        department,
        subcategory,
      });
    }
  }

  // Phase 2: AI for uncertain products (MISMATCH/UNCERTAIN)
  // Conditional Image Validation: Only use vision for UNCERTAIN or complex MISMATCH cases
  if (uncertain.length > 0 && useAi) {
    console.log(`[Smart Validator] Sending ${uncertain.length} products to AI for verification`);

    // Separate uncertain products into two groups:
    // - Strong MISMATCH (clear denied keyword) → text-only AI (faster)
    // - UNCERTAIN or weak MISMATCH → vision AI (more accurate)
    const textOnlyItems = [];
    const visionItems = [];

    for (const { product, result } of uncertain) {
      if (result.status === "MISMATCH" && result.reason.includes("denied keyword")) {
        // Strong MISMATCH based on denied keyword → text-only
        textOnlyItems.push({ product, result });
      } else {
        // UNCERTAIN or weak MISMATCH → vision needed
        visionItems.push({ product, result });
      }
    }

    console.log(`[Smart Validator] Conditional image validation: ${textOnlyItems.length} text-only, ${visionItems.length} with vision`);

    // Process text-only items (no image fetch, faster)
    if (textOnlyItems.length > 0) {
      try {
        // Temporarily disable vision for this batch
        const originalVisionSetting = process.env.AI_USE_VISION;
        process.env.AI_USE_VISION = "false";

        const aiResults = await verifyMismatchesWithAI({
          market,
          department,
          subcategory,
          items: textOnlyItems.map(t => t.product),
        });

        // Restore original setting
        if (originalVisionSetting !== undefined) {
          process.env.AI_USE_VISION = originalVisionSetting;
        } else {
          delete process.env.AI_USE_VISION;
        }

        for (const { product, result } of textOnlyItems) {
          const aiResult = aiResults.get(product.productID);
          const finalStatus = aiResult?.aiVisualStatus === "MATCH" ? "MATCH" : "MISMATCH";

          const validationResult = {
            productID: product.productID,
            productName: product.productName,
            validationStatus: finalStatus,
            ruleEngineResult: result,
            aiResult: aiResult || null,
            source: "ai-text-only",
            reason: aiResult?.aiVisualReason || result.reason,
          };
          results.set(product.productID, validationResult);

          if (useCache) {
            saveProductCacheEntry({
              ...product,
              ...validationResult,
              department,
              subcategory,
            });
          }
        }
      } catch (err) {
        console.error(`[Smart Validator] Text-only AI validation failed:`, err.message);
        // Fall back to rule engine results
        for (const { product, result } of textOnlyItems) {
          const validationResult = {
            productID: product.productID,
            productName: product.productName,
            validationStatus: result.status === "UNCERTAIN" ? "UNCERTAIN" : "MISMATCH",
            ruleEngineResult: result,
            aiResult: null,
            source: "rule-engine-fallback",
            reason: result.reason,
          };
          results.set(product.productID, validationResult);

          if (useCache) {
            saveProductCacheEntry({
              ...product,
              ...validationResult,
              department,
              subcategory,
            });
          }
        }
      }
    }

    // Process vision items (with image fetch, more accurate)
    if (visionItems.length > 0 && useVision) {
      try {
        const aiResults = await verifyMismatchesWithAI({
          market,
          department,
          subcategory,
          items: visionItems.map(v => v.product),
        });

        for (const { product, result } of visionItems) {
          const aiResult = aiResults.get(product.productID);
          const finalStatus = aiResult?.aiVisualStatus === "MATCH" ? "MATCH" : "MISMATCH";

          const validationResult = {
            productID: product.productID,
            productName: product.productName,
            validationStatus: finalStatus,
            ruleEngineResult: result,
            aiResult: aiResult || null,
            source: "ai-vision",
            reason: aiResult?.aiVisualReason || result.reason,
          };
          results.set(product.productID, validationResult);

          if (useCache) {
            saveProductCacheEntry({
              ...product,
              ...validationResult,
              department,
              subcategory,
            });
          }
        }
      } catch (err) {
        console.error(`[Smart Validator] Vision AI validation failed:`, err.message);
        // Fall back to rule engine results
        for (const { product, result } of visionItems) {
          const validationResult = {
            productID: product.productID,
            productName: product.productName,
            validationStatus: result.status === "UNCERTAIN" ? "UNCERTAIN" : "MISMATCH",
            ruleEngineResult: result,
            aiResult: null,
            source: "rule-engine-fallback",
            reason: result.reason,
          };
          results.set(product.productID, validationResult);

          if (useCache) {
            saveProductCacheEntry({
              ...product,
              ...validationResult,
              department,
              subcategory,
            });
          }
        }
      }
    } else if (visionItems.length > 0 && !useVision) {
      // Vision disabled, use text-only for all
      console.log(`[Smart Validator] Vision disabled, using text-only for ${visionItems.length} items`);
      for (const { product, result } of visionItems) {
        const validationResult = {
          productID: product.productID,
          productName: product.productName,
          validationStatus: result.status === "UNCERTAIN" ? "UNCERTAIN" : "MISMATCH",
          ruleEngineResult: result,
          aiResult: null,
          source: "rule-engine",
          reason: result.reason,
        };
        results.set(product.productID, validationResult);

        if (useCache) {
          saveProductCacheEntry({
            ...product,
            ...validationResult,
            department,
            subcategory,
          });
        }
      }
    }
  } else if (uncertain.length > 0 && !useAi) {
    // AI disabled, use rule engine results
    for (const { product, result } of uncertain) {
      const validationResult = {
        productID: product.productID,
        productName: product.productName,
        validationStatus: result.status === "UNCERTAIN" ? "UNCERTAIN" : "MISMATCH",
        ruleEngineResult: result,
        aiResult: null,
        source: "rule-engine",
        reason: result.reason,
      };
      results.set(product.productID, validationResult);

      if (useCache) {
        saveProductCacheEntry({
          ...product,
          ...validationResult,
          department,
          subcategory,
        });
      }
    }
  }

  // Calculate statistics
  const stats = {
    total: products.length,
    ruleEngineMatch: matched.length,
    aiVerified: uncertain.length,
    aiTextOnly: 0,
    aiVision: 0,
    finalMatch: Array.from(results.values()).filter(r => r.validationStatus === "MATCH").length,
    finalMismatch: Array.from(results.values()).filter(r => r.validationStatus === "MISMATCH").length,
    finalUncertain: Array.from(results.values()).filter(r => r.validationStatus === "UNCERTAIN").length,
    ruleEngineCoverage: ((matched.length / products.length) * 100).toFixed(1),
  };

  // Count AI method usage
  for (const result of results.values()) {
    if (result.source === "ai-text-only") stats.aiTextOnly++;
    if (result.source === "ai-vision") stats.aiVision++;
  }

  console.log(`[Smart Validator] Batch complete: ${stats.finalMatch} MATCH, ${stats.finalMismatch} MISMATCH, ${stats.finalUncertain} UNCERTAIN`);
  console.log(`[Smart Validator] AI breakdown: ${stats.aiTextOnly} text-only, ${stats.aiVision} with vision`);

  return { results: Array.from(results.values()), stats };
}

/**
 * Validate non-apparel category (Home, Christmas, Clearance) using smart validation
 */
export async function validateNonApparelCategorySmart(products, department, subcategory, market, options = {}) {
  const { useAi = true, useCache = true } = options;

  console.log(`[Smart Validator] Non-apparel category: ${department} > ${subcategory} (${products.length} products)`);

  // For non-apparel categories, we skip rule engine and go directly to AI
  // because these categories are more complex and vision-based

  if (useAi) {
    try {
      const aiResults = await validateNonApparelCategoryWithAI({
        market,
        department,
        subcategory,
        items: products,
      });

      const results = new Map();
      for (const product of products) {
        const aiResult = aiResults.get(product.productID);
        const finalStatus = aiResult?.aiVisualStatus === "MATCH" ? "MATCH" : "MISMATCH";

        const validationResult = {
          productID: product.productID,
          productName: product.productName,
          validationStatus: finalStatus,
          ruleEngineResult: null,
          aiResult: aiResult || null,
          source: "ai",
          reason: aiResult?.aiVisualReason || "Non-apparel category validated by AI",
        };
        results.set(product.productID, validationResult);

        if (useCache) {
          saveProductCacheEntry({
            ...product,
            ...validationResult,
            department,
            subcategory,
          });
        }
      }

      const stats = {
        total: products.length,
        aiVerified: products.length,
        finalMatch: Array.from(results.values()).filter(r => r.validationStatus === "MATCH").length,
        finalMismatch: Array.from(results.values()).filter(r => r.validationStatus === "MISMATCH").length,
      };

      console.log(`[Smart Validator] Non-apparel complete: ${stats.finalMatch} MATCH, ${stats.finalMismatch} MISMATCH`);

      return { results: Array.from(results.values()), stats };
    } catch (err) {
      console.error(`[Smart Validator] Non-apparel AI validation failed:`, err.message);
      return { results: [], stats: { total: products.length, error: err.message } };
    }
  }

  // AI disabled, return all as UNCERTAIN
  const results = products.map(product => ({
    productID: product.productID,
    productName: product.productName,
    validationStatus: "UNCERTAIN",
    ruleEngineResult: null,
    aiResult: null,
    source: "no-ai",
    reason: "AI disabled for non-apparel category",
  }));

  return { results, stats: { total: products.length, aiVerified: 0 } };
}
