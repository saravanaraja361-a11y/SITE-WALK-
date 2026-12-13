import { verifyMismatchesWithAI, isAiConfigured } from './ai-verifier.mjs';

console.log(`AI configured: ${isAiConfigured()}`);

const results = await verifyMismatchesWithAI({
  market: 'FR',
  department: 'women',
  subcategory: 'coats',
  items: [{
    productID: 'TEST',
    productName: 'Black wool coat',
    description: 'Black long wool coat',
  }],
});

console.log(results.size > 0 ? 'API WORKING — response received' : 'API NOT AVAILABLE — no valid response received');
