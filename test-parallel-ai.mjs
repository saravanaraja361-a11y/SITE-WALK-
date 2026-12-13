/**
 * Test script to verify parallel AI execution
 * This will make 5 AI calls using the verifyMismatchesWithAI function
 */

import { isAiConfigured, verifyMismatchesWithAI } from "./ai-verifier.mjs";

async function testParallelAI() {
  console.log("=== Testing Parallel AI Execution ===\n");

  if (!isAiConfigured()) {
    console.error("❌ No AI API keys configured. Please set up GEMINI_API_KEY or other providers in .env");
    process.exit(1);
  }

  console.log("✅ AI is configured\n");

  // Create 5 batches of test items
  const testBatches = [];
  for (let batchNum = 1; batchNum <= 5; batchNum++) {
    const items = [
      {
        productID: `TEST-${batchNum}-1`,
        productName: `Test Product ${batchNum}-1`,
        description: "A test product for parallel AI verification",
        imageUrl: null, // No image to avoid fetch issues
      },
    ];
    testBatches.push(
      verifyMismatchesWithAI({
        market: "FR",
        department: "Clothing",
        subcategory: "Dresses",
        items,
      })
        .then(result => {
          console.log(`✅ Batch ${batchNum} completed. Results:`, Object.fromEntries(result));
          return result;
        })
        .catch(err => {
          console.error(`❌ Batch ${batchNum} failed:`, err.message);
          return null;
        })
    );
  }

  console.log("🚀 Launching 5 parallel AI verification batches...\n");
  console.log("Watch for '[AI Parallel]' messages showing different keys being used\n");

  const startTime = Date.now();
  const results = await Promise.all(testBatches);
  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);

  console.log(`\n=== Summary ===`);
  console.log(`Total time: ${elapsed}s`);
  console.log(`Successful batches: ${results.filter(r => r !== null).length}/5`);
  console.log(`Failed batches: ${results.filter(r => r === null).length}/5`);

  // With 6 keys in parallel, 5 requests should complete in ~6-12 seconds
  // Sequential would take 30+ seconds (5 × 6s gap)
  if (elapsed < 20) {
    console.log(`\n✅ Parallel execution working! (${elapsed}s for 5 batches)`);
    console.log("   Expected: 6-12s with 6 parallel keys");
  } else {
    console.log(`\n⚠️ Sequential execution detected (${elapsed}s for 5 batches)`);
    console.log("   Expected sequential: 30s+ (5 × 6s gap)");
  }
}

testParallelAI().catch(err => {
  console.error("Fatal error:", err);
  process.exit(1);
});
