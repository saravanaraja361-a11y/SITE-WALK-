/**
 * Async Validation Workers
 * 
 * This module implements a worker pool for parallel validation.
 * Workers run in the background and validate products as they are collected.
 * 
 * Architecture:
 * - Product Queue: Holds products waiting for validation
 * - Worker Pool: Multiple workers process products from the queue
 * - Queue Management: Add products to queue, workers pick them up
 * - Statistics: Track progress and performance
 */

import { batchValidateProductsSmart, validateNonApparelCategorySmart } from "./smart-validator.mjs";

class ValidationWorkerPool {
  constructor(options = {}) {
    this.concurrency = options.concurrency || 3;
    this.queue = [];
    this.workers = [];
    this.isRunning = false;
    this.stats = {
      enqueued: 0,
      processed: 0,
      failed: 0,
      ruleEngineMatch: 0,
      aiVerified: 0,
    };
    this.market = options.market || "FR";
    this.useAi = options.useAi !== false;
    this.useVision = options.useVision !== false;
  }

  /**
   * Add products to the validation queue
   */
  enqueue(products, department, subcategory) {
    this.queue.push({
      products,
      department,
      subcategory,
      timestamp: Date.now(),
    });
    this.stats.enqueued += products.length;
    console.log(`[Async Workers] Enqueued ${products.length} products for ${department} > ${subcategory} (queue size: ${this.queue.length})`);
  }

  /**
   * Start the worker pool
   */
  start() {
    if (this.isRunning) {
      console.warn("[Async Workers] Already running");
      return;
    }

    this.isRunning = true;
    console.log(`[Async Workers] Starting ${this.concurrency} workers`);

    for (let i = 0; i < this.concurrency; i++) {
      this.spawnWorker(i);
    }
  }

  /**
   * Spawn a single worker
   */
  spawnWorker(workerId) {
    const worker = async () => {
      while (this.isRunning || this.queue.length > 0) {
        if (this.queue.length === 0) {
          // No work, wait a bit
          await new Promise(r => setTimeout(r, 100));
          continue;
        }

        // Get next batch from queue
        const batch = this.queue.shift();
        if (!batch) continue;

        try {
          console.log(`[Async Worker ${workerId}] Processing ${batch.products.length} products for ${batch.department} > ${batch.subcategory}`);

          // Check if non-apparel category
          const isNonApparel = ["home", "christmas", "clearance", "offers"].includes(batch.department.toLowerCase());

          let results;
          if (isNonApparel) {
            const { results: r } = await validateNonApparelCategorySmart(batch.products, batch.department, batch.subcategory, this.market, {
              useAi: this.useAi,
              useCache: true,
            });
            results = r;
          } else {
            const { results: r, stats: s } = await batchValidateProductsSmart(batch.products, batch.department, batch.subcategory, this.market, {
              useAi: this.useAi,
              useCache: true,
              useVision: this.useVision,
              autoDiscoverRules: true,
            });
            results = r;
            this.stats.ruleEngineMatch += s.ruleEngineMatch;
            this.stats.aiVerified += s.aiVerified;
          }

          this.stats.processed += results.length;
          console.log(`[Async Worker ${workerId}] Completed ${results.length} products for ${batch.department} > ${batch.subcategory}`);
        } catch (err) {
          console.error(`[Async Worker ${workerId}] Error processing batch:`, err.message);
          this.stats.failed += batch.products.length;
        }
      }

      console.log(`[Async Worker ${workerId}] Shutting down`);
    };

    this.workers.push(worker());
  }

  /**
   * Stop the worker pool
   */
  async stop() {
    console.log("[Async Workers] Stopping workers...");
    this.isRunning = false;

    // Wait for all workers to finish
    await Promise.all(this.workers);
    this.workers = [];

    console.log("[Async Workers] All workers stopped");
    this.printStats();
  }

  /**
   * Wait for queue to empty
   */
  async waitForCompletion() {
    while (this.queue.length > 0) {
      await new Promise(r => setTimeout(r, 500));
    }
    console.log("[Async Workers] Queue empty");
  }

  /**
   * Get current statistics
   */
  getStats() {
    return {
      ...this.stats,
      queueSize: this.queue.length,
      activeWorkers: this.workers.length,
    };
  }

  /**
   * Print statistics
   */
  printStats() {
    console.log("\n=== Async Workers Statistics ===");
    console.log(`Enqueued: ${this.stats.enqueued}`);
    console.log(`Processed: ${this.stats.processed}`);
    console.log(`Failed: ${this.stats.failed}`);
    console.log(`Rule Engine Match: ${this.stats.ruleEngineMatch}`);
    console.log(`AI Verified: ${this.stats.aiVerified}`);
    console.log(`Queue Size: ${this.queue.length}`);
    console.log("===============================\n");
  }
}

// Global worker pool instance
let globalWorkerPool = null;

/**
 * Initialize the global worker pool
 */
export function initWorkerPool(options = {}) {
  if (globalWorkerPool) {
    console.warn("[Async Workers] Pool already initialized");
    return globalWorkerPool;
  }

  globalWorkerPool = new ValidationWorkerPool(options);
  return globalWorkerPool;
}

/**
 * Get the global worker pool
 */
export function getWorkerPool() {
  return globalWorkerPool;
}

/**
 * Destroy the global worker pool
 */
export async function destroyWorkerPool() {
  if (globalWorkerPool) {
    await globalWorkerPool.stop();
    globalWorkerPool = null;
  }
}

/**
 * Helper function to add products to queue
 */
export function queueProductsForValidation(products, department, subcategory) {
  const pool = getWorkerPool();
  if (!pool) {
    console.warn("[Async Workers] Pool not initialized, skipping queue");
    return;
  }
  pool.enqueue(products, department, subcategory);
}
