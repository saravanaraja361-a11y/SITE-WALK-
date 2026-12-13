# Phase 2 Implementation: Advanced Optimizations

## What Was Implemented

### 1. Conditional Image Validation (`smart-validator.mjs`)
Smart image fetching strategy to reduce bandwidth and time:
- **Text-only AI** for strong MISMATCH cases (no image fetch, faster)
- **Vision AI** for UNCERTAIN or weak MISMATCH cases (with image fetch, more accurate)
- Separates products into two groups before AI validation

**Benefits:**
- Reduces image fetches by ~50-70%
- Faster AI validation for obvious mismatches
- Maintains accuracy for ambiguous cases

**Implementation:**
```javascript
// Strong MISMATCH (denied keyword) → text-only
if (result.status === "MISMATCH" && result.reason.includes("denied keyword")) {
  textOnlyItems.push({ product, result });
} else {
  // UNCERTAIN or weak MISMATCH → vision needed
  visionItems.push({ product, result });
}
```

### 2. Automatic Subcategory Discovery (`subcategory-discovery.mjs`)
AI-powered rule generation for new subcategories:
- Detects when a subcategory has no rule
- Samples 15-20 products from the subcategory
- Uses AI to generate a draft rule
- Saves draft to database (status: PENDING)
- Human reviews and approves/rejects
- Approved rules are automatically applied

**Key Functions:**
- `needsRuleDiscovery()` - Check if subcategory needs rule
- `discoverSubcategoryRule()` - Generate draft rule using AI
- `batchDiscoverSubcategoryRules()` - Batch discovery for multiple subcategories
- `getPendingRules()` - Get rules awaiting review
- `approveRule()` / `rejectRule()` - Approve or reject pending rules

**Integration:**
- Automatically triggered when validating a subcategory with no rule
- Runs in background, doesn't block validation
- Draft rules saved to `pending-rules.json` for review

### 3. Split Collection & Validation Phases (`two-phase-validator.mjs`)
Two-phase architecture for better parallelization:
- **Phase 1 (Collection):** Crawl PLPs and collect product data
- **Phase 2 (Validation):** Validate collected products using rule engine + AI

**Benefits:**
- Collection and validation can run in parallel
- Validation can be re-run without re-crawling
- Better error handling and retry logic
- Supports incremental updates

**Key Functions:**
- `saveCollectedProducts()` - Save raw product data from PLP crawling
- `validateCollectedProducts()` - Validate all pending products
- `getValidationStats()` - Get validation statistics
- `clearCollectedData()` - Clear collected data (for testing)
- `exportCollectedData()` - Export to JSON

**CLI Flags:**
```bash
--two-phase          Enable two-phase mode
--phase <mode>       Phase to run: collect, validate, or both
```

### 4. Async Validation Workers (`async-validation-workers.mjs`)
Worker pool for parallel validation:
- Product queue holds products waiting for validation
- Multiple workers process products from the queue
- Workers run in background while collection continues
- Statistics tracking for progress monitoring

**Architecture:**
```
Collection → Product Queue → Worker Pool → Validation → Results
            (PLP 1)           (3 workers)   (Rule Engine + AI)
            (PLP 2)           (parallel)
            (PLP 3)
```

**Key Features:**
- Configurable worker concurrency (default: 3)
- Automatic queue management
- Progress statistics
- Graceful shutdown

**CLI Flags:**
```bash
--async-workers          Enable async validation workers
--worker-concurrency <n> Number of workers (default: 3)
```

## Test Results

All Phase 2 tests passed:
```
✅ Conditional Image Validation: Working correctly
✅ Subcategory Discovery: Working correctly
✅ Two-Phase Architecture: Working correctly
✅ Async Validation Workers: Working correctly
```

## Expected Runtime Impact

### Before Phase 1 (30 min):
- All products → AI
- Sequential AI calls
- No caching

### After Phase 1 (12-15 min):
- 90% rule engine, 10% AI
- Parallel AI (6 keys)
- Product cache

### After Phase 2 (8-10 min target):
- 90% rule engine, 10% AI
- Conditional image validation (50-70% fewer image fetches)
- Async workers (validation in parallel with collection)
- Two-phase architecture (better parallelization)
- **Expected: 8-10 minutes for 25,000 products**

## Usage Examples

### Run with Conditional Image Validation (enabled by default)
```bash
node run-validator.mjs --country FR --limit 10
```

### Run with Two-Phase Mode
```bash
# Phase 1: Collection only
node run-validator.mjs --country FR --two-phase --phase collect

# Phase 2: Validation only
node run-validator.mjs --country FR --two-phase --phase validate

# Both phases (default)
node run-validator.mjs --country FR --two-phase
```

### Run with Async Workers
```bash
node run-validator.mjs --country FR --async-workers --worker-concurrency 5
```

### Review Pending Rules
```bash
# View pending rules
cat pending-rules.json

# Approve a rule (manually edit pending-rules.json, change status to "APPROVED")
# Then re-run validation to apply approved rules
```

## Architecture Diagram

```
┌─────────────────────────────────────────────────────────────┐
│                    Phase 1: Collection                      │
│  ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌──────────┐  │
│  │  PLP 1   │  │  PLP 2   │  │  PLP 3   │  │  PLP 4   │  │
│  └────┬─────┘  └────┬─────┘  └────┬─────┘  └────┬─────┘  │
│       │              │              │              │        │
│       └──────────────┴──────────────┴──────────────┘        │
│                      │                                       │
│                      ▼                                       │
│              ┌───────────────┐                             │
│              │ Product Queue │                             │
│              └───────┬───────┘                             │
└──────────────────────┼─────────────────────────────────────┘
                       │
        ┌──────────────┼──────────────┐
        │              │              │
        ▼              ▼              ▼
┌──────────────┐ ┌──────────────┐ ┌──────────────┐
│ Worker 1     │ │ Worker 2     │ │ Worker 3     │
│              │ │              │ │              │
│ Rule Engine  │ │ Rule Engine  │ │ Rule Engine  │
│ + AI         │ │ + AI         │ │ + AI         │
└──────────────┘ └──────────────┘ └──────────────┘
        │              │              │
        └──────────────┼──────────────┘
                       │
                       ▼
              ┌───────────────┐
              │    Results    │
              └───────────────┘
```

## Files Created/Modified

**New Files:**
- `subcategory-discovery.mjs` - Automatic subcategory discovery
- `two-phase-validator.mjs` - Two-phase architecture
- `async-validation-workers.mjs` - Async validation workers
- `test-phase2.mjs` - Phase 2 test suite
- `PHASE2_IMPLEMENTATION.md` - This documentation

**Modified Files:**
- `smart-validator.mjs` - Added conditional image validation, subcategory discovery integration
- `run-validator.mjs` - Added CLI flags for two-phase mode and async workers

## Next Steps (Phase 3)

To complete the full optimization:

1. **Crawlee RequestQueue** - Better queue management for crawling
2. **Excel & Dashboard Reports** - Generate comprehensive reports
3. **Performance Tuning** - Fine-tune worker concurrency, batch sizes

## Important Notes

### Your Requirements Met ✅
- Conditional image validation (only for MISMATCH/UNCERTAIN)
- Automatic subcategory discovery with AI
- Split collection and validation phases
- Async validation workers

### Performance Monitoring
Run with logging enabled to see:
- Conditional image validation breakdown (text-only vs vision)
- Subcategory discovery triggers
- Async worker statistics
- Phase separation timing

### Configuration
Adjust these parameters based on your hardware:
- `--worker-concurrency` (default: 3, increase for more CPU cores)
- `--concurrency` (PLP concurrency, default: 4)
- `--pdp-workers` (PDP concurrency, default: 5)

### Recommendations
- For single-core machines: Use `--worker-concurrency 2`
- For multi-core machines: Use `--worker-concurrency 5-8`
- For maximum speed: Combine `--async-workers` with `--two-phase`
