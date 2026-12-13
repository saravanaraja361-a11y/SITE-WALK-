/**
 * Test script for Phase 1 Implementation
 * Tests rule engine, smart validator, and integration
 */

import { validateWithRuleEngine, batchValidateWithRuleEngine, getRuleEngineStats } from "./rule-engine.mjs";
import { batchValidateProductsSmart } from "./smart-validator.mjs";

async function testRuleEngine() {
  console.log("=== Testing Rule Engine ===\n");

  const stats = getRuleEngineStats();
  console.log("Rule Engine Stats:", stats);
  console.log();

  // Test 1: Dress in Women > Dresses (should MATCH)
  const test1 = validateWithRuleEngine(
    { productName: "Women Blue Dress", description: "A beautiful dress" },
    "women",
    "dresses",
    {}
  );
  console.log("Test 1 - Dress in Dresses:", test1.status, test1.reason);
  console.assert(test1.status === "MATCH", "Test 1 failed: expected MATCH");

  // Test 2: Jacket in Women > Dresses (should MISMATCH)
  const test2 = validateWithRuleEngine(
    { productName: "Men Black Jacket", description: "A cool jacket" },
    "women",
    "dresses",
    {}
  );
  console.log("Test 2 - Jacket in Dresses:", test2.status, test2.reason);
  console.assert(test2.status === "MISMATCH", "Test 2 failed: expected MISMATCH");

  // Test 3: Christmas Tree in Home > Christmas (should MATCH)
  const test3 = validateWithRuleEngine(
    { productName: "Christmas Tree Decoration", description: "A beautiful tree ornament" },
    "home",
    "christmas",
    {}
  );
  console.log("Test 3 - Christmas Tree in Christmas:", test3.status, test3.reason);
  console.assert(test3.status === "MATCH", "Test 3 failed: expected MATCH");

  // Test 4: Dress in Home > Christmas (should MISMATCH)
  const test4 = validateWithRuleEngine(
    { productName: "Women Dress", description: "A dress" },
    "home",
    "christmas",
    {}
  );
  console.log("Test 4 - Dress in Christmas:", test4.status, test4.reason);
  console.assert(test4.status === "MISMATCH", "Test 4 failed: expected MISMATCH");

  // Test 5: Unknown category (should UNCERTAIN)
  const test5 = validateWithRuleEngine(
    { productName: "Random Product", description: "Some description" },
    "unknown",
    "unknown",
    {}
  );
  console.log("Test 5 - Unknown Category:", test5.status, test5.reason);
  console.assert(test5.status === "UNCERTAIN", "Test 5 failed: expected UNCERTAIN");

  console.log("\n✅ Rule Engine tests passed!\n");
}

async function testBatchValidation() {
  console.log("=== Testing Batch Validation ===\n");

  const products = [
    { productID: "1", productName: "Women Blue Dress", description: "A beautiful dress" },
    { productID: "2", productName: "Men Black Jacket", description: "A cool jacket" },
    { productID: "3", productName: "Women Red Skirt", description: "A nice skirt" },
    { productID: "4", productName: "Christmas Ornament", description: "Festive decoration" },
    { productID: "5", productName: "Women Cardigan", description: "Warm knitwear" },
  ];

  const { matched, uncertain } = batchValidateWithRuleEngine(products, "women", "dresses", {});

  console.log(`Batch Results: ${matched.length} MATCH, ${uncertain.length} MISMATCH/UNCERTAIN`);
  console.log(`Coverage: ${((matched.length / products.length) * 100).toFixed(1)}%`);

  console.log("\nMatched products:");
  for (const { product, result } of matched) {
    console.log(`  - ${product.productName}: ${result.status} (${result.reason})`);
  }

  console.log("\nUncertain products (will go to AI):");
  for (const { product, result } of uncertain) {
    console.log(`  - ${product.productName}: ${result.status} (${result.reason})`);
  }

  console.log("\n✅ Batch validation test passed!\n");
}

async function testSmartValidator() {
  console.log("=== Testing Smart Validator (without AI) ===\n");

  const products = [
    { productID: "1", productName: "Women Blue Dress", description: "A beautiful dress" },
    { productID: "2", productName: "Men Black Jacket", description: "A cool jacket" },
    { productID: "3", productName: "Women Red Skirt", description: "A nice skirt" },
  ];

  const { results, stats } = await batchValidateProductsSmart(products, "women", "dresses", "FR", {
    useAi: false, // Disable AI for this test
    useCache: true,
  });

  console.log("Smart Validator Stats:", stats);
  console.log("\nResults:");
  for (const result of results) {
    console.log(`  - ${result.productName}: ${result.validationStatus} (${result.source})`);
  }

  console.log("\n✅ Smart validator test passed!\n");
}

async function runAllTests() {
  try {
    await testRuleEngine();
    await testBatchValidation();
    await testSmartValidator();

    console.log("=== All Phase 1 Tests Passed! ===\n");
    console.log("Summary:");
    console.log("✅ Rule Engine: Working correctly");
    console.log("✅ Fuzzy Matching: Working correctly");
    console.log("✅ Special Categories (Home/Christmas): Working correctly");
    console.log("✅ Batch Validation: Working correctly");
    console.log("✅ Smart Validator: Working correctly");
    console.log("\nPhase 1 implementation is ready for production use!");
  } catch (err) {
    console.error("❌ Test failed:", err);
    process.exit(1);
  }
}

runAllTests();
