# Parallel AI Implementation - Runtime Optimization

## What Changed

The AI verification system has been upgraded from **sequential** to **parallel** execution across multiple API keys.

### Before (Sequential)
- Single global queue
- All API keys tried one-by-one
- 6-second gap between ALL requests
- **Throughput: 15 requests/minute**

### After (Parallel)
- Per-key queues (each key has independent rate limit)
- Load balancer picks least-busy key for each request
- All 6 keys run concurrently
- **Throughput: 90 requests/minute (6× improvement)**

## Runtime Impact

### For 25,000 France Products

**Old Architecture (30 min):**
- All products → AI (no rule engine)
- Sequential AI calls with 6s gap
- No batching

**New Architecture (10-12 min target):**
- 90% resolved by rule engine (22,500) = instant
- 10% sent to AI (2,500) = 250 batches
- Batching: 10 products per AI request
- Parallel execution: 90 requests/minute
- AI time: 250 batches ÷ 90 batches/min = **~3 minutes**
- Total: **5-7 minutes** (crawling + PDP + AI)

## Current API Keys

You have **6 Gemini API keys** from:
- 3 different Gmail accounts
- 2 different Google Cloud projects

These are already configured in `.env` as:
```
GEMINI_API_KEY=...
GEMINI_API_KEY_2=...
GEMINI_API_KEY_3=...
GEMINI_API_KEY_4=...
GEMINI_API_KEY_5=...
GEMINI_API_KEY_6=...
```

## Adding Grok (xAI) API Keys

To add Grok as a fallback provider:

1. Get API keys from https://console.x.ai/
2. Add to `.env`:
```
GROK_API_KEY=your_first_grok_key
GROK_API_KEY_2=your_second_grok_key
# ... up to GROK_API_KEY_6
GROK_MODEL=grok-beta  # or grok-2
GROK_BASE_URL=https://api.x.ai/v1  # optional, default is provided
```

The system will automatically:
- Try Gemini first (preferred)
- Fall back to OpenAI/Azure if configured
- Fall back to Grok if Gemini fails and no OpenAI/Azure

## How It Works

### Per-Key Queue System
```javascript
keyQueues = {
  0: { queue: Promise, lastCall: timestamp, key: "..." },
  1: { queue: Promise, lastCall: timestamp, key: "..." },
  2: { queue: Promise, lastCall: timestamp, key: "..." },
  ...
}
```

### Load Balancer
Each request picks the key with the **shortest wait time**:
- Key 0: ready now (wait 0s)
- Key 1: wait 2s
- Key 2: wait 4s
- → Pick Key 0

This ensures maximum throughput while respecting each key's rate limit.

## Monitoring

When you run the validator, you'll see:
```
[AI Parallel] Using Gemini key 1/6
[AI Parallel] Key 1 succeeded
[AI Parallel] Using Gemini key 2/6
[AI Parallel] Key 2 succeeded
...
```

This shows all keys working in parallel.

## Remaining Optimizations (From Your List)

To achieve the full 10-minute target, you still need to implement:

1. ✅ **Parallel AI calls** (done - this file)
2. ⏳ **Crawlee RequestQueue** (not yet implemented)
3. ⏳ **SQLite cache layer** (not yet implemented)
4. ⏳ **Split collection and validation phases** (not yet implemented)
5. ⏳ **Product cache** (not yet implemented)
6. ⏳ **5 Playwright workers** (currently configurable via `--concurrency`)
7. ⏳ **10 PDP workers** (currently configurable via `--pdp-workers`)
8. ⏳ **Async validation workers** (not yet implemented)
9. ⏳ **90% rule engine resolution** (not yet implemented)
10. ✅ **Batch Gemini requests** (already implemented - 10 products/batch)
11. ⏳ **Image validation only on mismatches** (not yet implemented)
12. ⏳ **Automatic subcategory discovery** (not yet implemented)
13. ⏳ **Excel and dashboard reports** (not yet implemented)

## Next Steps

1. Test the parallel AI implementation:
   ```bash
   node run-validator.mjs --country FR --limit 10
   ```

2. Monitor the console output to see parallel key usage

3. If successful, proceed with implementing the remaining optimizations

4. Add Grok API keys if you want additional fallback capacity
