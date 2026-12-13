/**
 * Rule Engine for Product Validation
 * 
 * This module implements deterministic rule-based validation to reduce AI calls.
 * 
 * Architecture:
 * 1. Rule Engine checks product against rules first
 * 2. If MATCH → Accept (no AI needed)
 * 3. If MISMATCH → Send to AI for verification (user requirement)
 * 4. If UNCERTAIN → Send to AI for verification
 * 
 * Target: 90% of products resolved by rule engine
 */

import fs from "node:fs";
import path from "node:path";
import { getDb } from "./db.mjs";

// Load TYPES and RULES from Test code.txt
const SCRIPT_PATH = path.resolve(process.cwd(), "Test code.txt");

let cachedRules = null;
let cachedTypes = null;
let cachedGroups = null;
let cachedApprovedRules = null;

function loadRulesFromScript() {
  if (cachedRules && cachedTypes && cachedGroups) {
    return { RULES: cachedRules, TYPES: cachedTypes, GROUPS: cachedGroups };
  }

  if (!fs.existsSync(SCRIPT_PATH)) {
    console.warn("[Rule Engine] Test code.txt not found, using empty rules");
    return { RULES: {}, TYPES: {}, GROUPS: {} };
  }

  const scriptContent = fs.readFileSync(SCRIPT_PATH, "utf8");

  try {
    // Extract the section between "// ONTOLOGY / RULES" and the next major section
    const ontologyStart = scriptContent.indexOf("// ONTOLOGY / RULES");
    if (ontologyStart === -1) {
      console.warn("[Rule Engine] Could not find ONTOLOGY section in Test code.txt");
      return { RULES: {}, TYPES: {}, GROUPS: {} };
    }

    // Find the end of the ontology section (next major comment or function)
    const ontologyEnd = scriptContent.indexOf("\n//", ontologyStart + 20);
    const ontologySection = ontologyEnd === -1 
      ? scriptContent.slice(ontologyStart)
      : scriptContent.slice(ontologyStart, ontologyEnd);

    // Create a function to evaluate the ontology section
    const evalOntology = new Function(ontologySection + "\nreturn { TYPES, GROUPS, RULES };");
    const { TYPES, GROUPS, RULES } = evalOntology();

    cachedTypes = TYPES || {};
    cachedGroups = GROUPS || {};
    cachedRules = RULES || {};

    console.log(`[Rule Engine] Loaded ${Object.keys(cachedTypes).length} types, ${Object.keys(cachedGroups).length} groups, rules for ${Object.keys(cachedRules).length} departments`);

    return { RULES: cachedRules, TYPES: cachedTypes, GROUPS: cachedGroups };
  } catch (err) {
    console.error("[Rule Engine] Failed to parse rules:", err.message);
    console.error("[Rule Engine] Falling back to inline rules");

    // Fallback: define basic rules inline
    cachedTypes = {
      dress: ["dress", "midi dress", "maxi dress", "mini dress"],
      jacket: ["jacket", "coat", "blazer", "parka"],
      shoe: ["shoe", "boot", "trainer", "sandal"],
      trouser: ["trouser", "pants", "jeans", "chino"],
      top: ["top", "shirt", "blouse", "tshirt"],
    };
    cachedGroups = {
      outerwear: ["jacket", "coat", "blazer", "parka"],
      footwear: ["shoe", "boot", "trainer", "sandal"],
      bottoms: ["trouser", "pants", "jeans", "chino"],
      tops: ["top", "shirt", "blouse", "tshirt"],
    };
    cachedRules = {
      women: {
        "dresses": { allow: ["dress"], deny: ["jacket", "shoe", "trouser"] },
        "coats and jackets": { allow: ["jacket", "coat"], deny: ["dress", "shoe", "trouser"] },
      },
      men: {
        "coats and jackets": { allow: ["jacket", "coat"], deny: ["dress", "shoe", "trouser"] },
      },
    };

    return { RULES: cachedRules, TYPES: cachedTypes, GROUPS: cachedGroups };
  }
}

// Additional rules for Home, Christmas, Clearance categories
const SPECIAL_CATEGORY_RULES = {
  home: {
    "home": {
      allow: ["home", "furniture", "bedding", "kitchen", "cookware", "dining", "decor", "lighting", "rug", "curtain", "cushion", "throw", "storage", "organiser", "bathroom", "towels", "sofa", "table", "chair", "bed", "wardrobe", "lamp", "candle", "vase", "picture", "mirror"],
      deny: ["dress", "jacket", "shoe", "trouser", "jeans", "skirt", "blouse", "shirt", "jumper", "cardigan", "hoodie", "sweatshirt", "bra", "knickers", "swimsuit", "bikini"],
      acceptAny: false,
    },
    "christmas": {
      allow: ["christmas", "bauble", "tree", "wreath", "advent", "garland", "light", "decor", "ornament", "stocking", "cracker", "gift", "wrap", "card", "santa", "reindeer", "snowman", "decoration", "festive", "xmas"],
      deny: ["dress", "jacket", "shoe", "trouser", "jeans", "skirt", "blouse", "shirt", "jumper", "cardigan", "hoodie", "sweatshirt", "bra", "knickers", "swimsuit", "bikini"],
      acceptAny: false,
    },
    "clearance": {
      acceptAny: true, // Clearance can contain anything, use AI for verification
    },
    "offers": {
      acceptAny: true, // Offers can contain anything, use AI for verification
    },
  },
  clearance: {
    "clearance": {
      acceptAny: true,
    },
  },
  offers: {
    "offers": {
      acceptAny: true,
    },
  },
};

/**
 * Detect product type from product name using TYPES keywords
 */
function detectProductType(productName, TYPES) {
  if (!productName) return null;
  
  const nameLower = productName.toLowerCase();
  
  for (const [typeKey, keywords] of Object.entries(TYPES)) {
    for (const keyword of keywords) {
      if (nameLower.includes(keyword.toLowerCase())) {
        return typeKey;
      }
    }
  }
  
  return null;
}

/**
 * Check if a product matches a rule
 * Returns: { match: boolean, status: "MATCH" | "MISMATCH" | "UNCERTAIN", reason: string }
 */
function checkProductAgainstRule(product, rule, TYPES, GROUPS) {
  const { productName, description } = product;
  const nameLower = (productName || "").toLowerCase();
  const descLower = (description || "").toLowerCase();
  const combinedText = `${nameLower} ${descLower}`;

  // If acceptAny is true, always MATCH
  if (rule.acceptAny) {
    return { match: true, status: "MATCH", reason: "Rule accepts any product for this category" };
  }

  const allow = rule.allow || [];
  const deny = rule.deny || [];

  // Helper function to get keywords for a type (handles both TYPES keys and raw keywords)
  const getKeywords = (type) => {
    if (TYPES[type]) {
      return TYPES[type]; // It's a TYPES key
    }
    return [type]; // It's a raw keyword
  };

  // Expand group references (e.g., "outerwear" -> ["coat", "jacket", ...])
  const expandGroups = (types) => {
    return types.flatMap(t => {
      if (GROUPS[t]) {
        return GROUPS[t]; // It's a group, expand to type keys
      }
      return [t]; // It's a type key or raw keyword
    });
  };

  const expandedAllow = expandGroups(allow);
  const expandedDeny = expandGroups(deny);

  // Check deny list first (deny takes precedence)
  if (expandedDeny.length > 0) {
    for (const denyType of expandedDeny) {
      const denyKeywords = getKeywords(denyType);
      for (const keyword of denyKeywords) {
        if (combinedText.includes(keyword.toLowerCase())) {
          return { match: false, status: "MISMATCH", reason: `Product contains denied keyword "${keyword}" (${denyType})` };
        }
      }
    }
  }

  // Check allow list
  if (expandedAllow.length > 0) {
    let hasAllowedKeyword = false;
    for (const allowType of expandedAllow) {
      const allowKeywords = getKeywords(allowType);
      for (const keyword of allowKeywords) {
        if (combinedText.includes(keyword.toLowerCase())) {
          hasAllowedKeyword = true;
          break;
        }
      }
      if (hasAllowedKeyword) break;
    }

    if (hasAllowedKeyword) {
      return { match: true, status: "MATCH", reason: "Product matches allowed keywords" };
    } else {
      return { match: false, status: "MISMATCH", reason: "Product does not contain any allowed keywords" };
    }
  }

  // No allow/deny rules defined → UNCERTAIN
  return { match: false, status: "UNCERTAIN", reason: "No specific rules for this category" };
}

/**
 * Find matching rule key with fuzzy matching
 * Handles cases where subcategory names differ slightly (e.g., "dresses" vs "dresses and jumpsuits")
 */
function findMatchingRuleKey(ruleKeys, subcategory) {
  const subLower = subcategory.toLowerCase();
  
  // Exact match first
  if (ruleKeys.includes(subcategory)) {
    return subcategory;
  }

  // Fuzzy match: check if subcategory is contained in rule key or vice versa
  for (const key of ruleKeys) {
    const keyLower = key.toLowerCase();
    if (subLower.includes(keyLower) || keyLower.includes(subLower)) {
      return key;
    }
  }

  // Word-based matching
  const subWords = subLower.split(/\s+/);
  for (const key of ruleKeys) {
    const keyWords = key.toLowerCase().split(/\s+/);
    const commonWords = subWords.filter(w => keyWords.includes(w));
    if (commonWords.length >= 1) {
      return key;
    }
  }

  return null;
}

/**
 * Main validation function using rule engine
 *
 * @param {Object} product - Product object with productName, description, etc.
 * @param {string} department - Department (e.g., "women", "men", "home")
 * @param {string} subcategory - Subcategory (e.g., "dresses", "coats and jackets")
 * @param {Object} approvedRules - Optional approved rules from database (if not provided, loads from DB automatically)
 *
 * @returns {Object} - { status: "MATCH" | "MISMATCH" | "UNCERTAIN", reason: string, source: "rule-engine" }
 */
export function validateWithRuleEngine(product, department, subcategory, approvedRules = null) {
  const { RULES, TYPES, GROUPS } = loadRulesFromScript();

  // Load approved rules from database if not provided
  const dbApprovedRules = approvedRules !== null ? approvedRules : loadApprovedRulesFromDatabase();

  // Check approved rules first (highest priority) - from database (AI-generated, auto-approved)
  if (dbApprovedRules[department]) {
    const matchedKey = findMatchingRuleKey(Object.keys(dbApprovedRules[department]), subcategory);
    if (matchedKey) {
      const rule = dbApprovedRules[department][matchedKey];
      const result = checkProductAgainstRule(product, rule, TYPES, GROUPS);
      return { ...result, source: "approved-rule", matchedKey };
    }
  }

  // Check hardcoded rules from Test code.txt
  if (RULES[department]) {
    const matchedKey = findMatchingRuleKey(Object.keys(RULES[department]), subcategory);
    if (matchedKey) {
      const rule = RULES[department][matchedKey];
      const result = checkProductAgainstRule(product, rule, TYPES, GROUPS);
      return { ...result, source: "hardcoded-rule", matchedKey };
    }
  }

  // Check special category rules (Home, Christmas, Clearance)
  if (SPECIAL_CATEGORY_RULES[department]) {
    const matchedKey = findMatchingRuleKey(Object.keys(SPECIAL_CATEGORY_RULES[department]), subcategory);
    if (matchedKey) {
      const rule = SPECIAL_CATEGORY_RULES[department][matchedKey];
      const result = checkProductAgainstRule(product, rule, TYPES, GROUPS);
      return { ...result, source: "special-rule", matchedKey };
    }
  }

  // No rule found → UNCERTAIN (send to AI)
  return {
    match: false,
    status: "UNCERTAIN",
    reason: `No rule found for department "${department}" > subcategory "${subcategory}"`,
    source: "no-rule"
  };
}

/**
 * Batch validate products using rule engine
 * Returns two arrays: matched (no AI needed) and uncertain (need AI)
 */
export function batchValidateWithRuleEngine(products, department, subcategory, approvedRules = null) {
  const matched = [];
  const uncertain = [];

  for (const product of products) {
    const result = validateWithRuleEngine(product, department, subcategory, approvedRules);

    if (result.status === "MATCH") {
      matched.push({ product, result });
    } else {
      // MISMATCH or UNCERTAIN → send to AI (user requirement)
      uncertain.push({ product, result });
    }
  }

  return { matched, uncertain };
}

/**
 * Get statistics on rule engine coverage
 */
export function getRuleEngineStats() {
  const { RULES, TYPES, GROUPS } = loadRulesFromScript();
  
  let totalRules = 0;
  for (const dept of Object.values(RULES)) {
    totalRules += Object.keys(dept).length;
  }

  return {
    typesCount: Object.keys(TYPES).length,
    groupsCount: Object.keys(GROUPS).length,
    departmentsCount: Object.keys(RULES).length,
    totalRules,
  };
}

/**
 * Load approved rules from database
 * These are AI-generated rules that have been approved
 */
function loadApprovedRulesFromDatabase() {
  if (cachedApprovedRules !== null) {
    return cachedApprovedRules;
  }

  try {
    const database = getDb();
    const rows = database
      .prepare("SELECT department, subcategory, draft_rule_json FROM draft_rules WHERE status = 'APPROVED'")
      .all();

    const approvedRules = {};
    for (const row of rows) {
      const { department, subcategory, draft_rule_json } = row;
      const draftRule = JSON.parse(draft_rule_json);

      if (!approvedRules[department]) {
        approvedRules[department] = {};
      }
      approvedRules[department][subcategory] = draftRule;
    }

    cachedApprovedRules = approvedRules;
    const ruleCount = Object.values(approvedRules).reduce((sum, dept) => sum + Object.keys(dept).length, 0);
    console.log(`[Rule Engine] Loaded ${ruleCount} approved rules from database`);
    return approvedRules;
  } catch (err) {
    console.warn("[Rule Engine] Could not load approved rules from database:", err.message);
    return {};
  }
}

/**
 * Clear cached rules (useful for testing or when rules are updated)
 */
export function clearRuleCache() {
  cachedRules = null;
  cachedTypes = null;
  cachedGroups = null;
  cachedApprovedRules = null;
  console.log("[Rule Engine] Cache cleared");
}

/**
 * Export the load function for testing
 */
export { loadRulesFromScript };
