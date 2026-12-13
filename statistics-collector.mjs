/**
 * Statistics Collector
 * 
 * Collects and aggregates comprehensive statistics from validation runs.
 */

import { getDb } from "./db.mjs";
import { getValidationStats } from "./two-phase-validator.mjs";
import { getPendingRules } from "./subcategory-discovery.mjs";
import { getRuleEngineStats } from "./rule-engine.mjs";

/**
 * Get comprehensive statistics for a validation run
 */
export function getComprehensiveStats() {
  const database = getDb();
  
  // Run statistics
  const runStats = database
    .prepare(`
      SELECT 
        COUNT(*) as total_runs,
        SUM(categories_total) as total_categories_scanned,
        SUM(categories_scanned) as total_categories_completed,
        SUM(mismatches_total) as total_mismatches,
        SUM(http401_total) as total_401_errors,
        SUM(waf_blocked) as total_waf_blocked
      FROM runs
    `)
    .get();

  // Category statistics
  const categoryStats = database
    .prepare(`
      SELECT 
        department,
        status,
        COUNT(*) as count,
        AVG(mismatches) as avg_mismatches,
        AVG(http401) as avg_401,
        AVG(elapsed_sec) as avg_time
      FROM category_results
      GROUP BY department, status
    `)
    .all();

  // Validation statistics
  const validationStats = getValidationStats();

  // Rule engine statistics
  const ruleEngineStats = getRuleEngineStats();

  // Pending rules
  const pendingRules = getPendingRules();

  // Draft rule statistics
  const draftRuleStats = database
    .prepare(`
      SELECT 
        status,
        COUNT(*) as count
      FROM draft_rules
      GROUP BY status
    `)
    .all();

  return {
    runs: runStats,
    categories: categoryStats,
    validation: validationStats,
    ruleEngine: ruleEngineStats,
    pendingRules: pendingRules.length,
    draftRules: draftRuleStats,
  };
}

/**
 * Get performance metrics
 */
export function getPerformanceMetrics() {
  const database = getDb();

  const metrics = database
    .prepare(`
      SELECT 
        AVG(elapsed_sec) as avg_time_per_category,
        MIN(elapsed_sec) as min_time,
        MAX(elapsed_sec) as max_time,
        SUM(CASE WHEN status = 'PASS' THEN 1 ELSE 0 END) as passed,
        SUM(CASE WHEN status = 'ISSUES' THEN 1 ELSE 0 END) as issues,
        SUM(CASE WHEN status = 'WAF_BLOCKED' THEN 1 ELSE 0 END) as blocked
      FROM category_results
      WHERE elapsed_sec IS NOT NULL
    `)
    .get();

  return metrics;
}

/**
 * Get category-specific statistics
 */
export function getCategoryStats(department) {
  const database = getDb();

  const stats = database
    .prepare(`
      SELECT 
        subcategory,
        status,
        displayed_count,
        unique_ids,
        mismatches,
        http401,
        elapsed_sec,
        error
      FROM category_results
      WHERE department = ?
      ORDER BY subcategory
    `)
    .all(department);

  return stats;
}

/**
 * Get recent run history
 */
export function getRecentRuns(limit = 10) {
  const database = getDb();

  const runs = database
    .prepare(`
      SELECT 
        id,
        country,
        started_at,
        finished_at,
        categories_total,
        categories_scanned,
        mismatches_total,
        http401_total,
        waf_blocked
      FROM runs
      ORDER BY started_at DESC
      LIMIT ?
    `)
    .all(limit);

  return runs;
}

/**
 * Print statistics summary to console
 */
export function printStatsSummary() {
  const stats = getComprehensiveStats();
  const metrics = getPerformanceMetrics();

  console.log("\n=== Comprehensive Statistics Summary ===\n");

  console.log("Run Statistics:");
  console.log(`  Total Runs: ${stats.runs.total_runs || 0}`);
  console.log(`  Total Categories Scanned: ${stats.runs.total_categories_scanned || 0}`);
  console.log(`  Total Categories Completed: ${stats.runs.total_categories_completed || 0}`);
  console.log(`  Total Mismatches: ${stats.runs.total_mismatches || 0}`);
  console.log(`  Total 401 Errors: ${stats.runs.total_401_errors || 0}`);
  console.log(`  Total WAF Blocked: ${stats.runs.total_waf_blocked || 0}`);

  console.log("\nValidation Statistics:");
  console.log(`  Total Products: ${stats.validation.total || 0}`);
  console.log(`  Match: ${stats.validation.match || 0}`);
  console.log(`  Mismatch: ${stats.validation.mismatch || 0}`);
  console.log(`  Uncertain: ${stats.validation.uncertain || 0}`);
  console.log(`  Pending: ${stats.validation.pending || 0}`);
  const coverage = stats.validation.total > 0 
    ? ((stats.validation.match / stats.validation.total) * 100).toFixed(1) 
    : "0";
  console.log(`  Rule Engine Coverage: ${coverage}%`);

  console.log("\nRule Engine Statistics:");
  console.log(`  Types: ${stats.ruleEngine.typesCount || 0}`);
  console.log(`  Groups: ${stats.ruleEngine.groupsCount || 0}`);
  console.log(`  Departments: ${stats.ruleEngine.departmentsCount || 0}`);
  console.log(`  Total Rules: ${stats.ruleEngine.totalRules || 0}`);

  console.log("\nPending Rules:");
  console.log(`  Total: ${stats.pendingRules || 0}`);

  console.log("\nDraft Rules Status:");
  for (const dr of stats.draftRules) {
    console.log(`  ${dr.status}: ${dr.count}`);
  }

  console.log("\nPerformance Metrics:");
  console.log(`  Avg Time per Category: ${metrics.avg_time_per_category?.toFixed(2) || 0}s`);
  console.log(`  Min Time: ${metrics.min_time?.toFixed(2) || 0}s`);
  console.log(`  Max Time: ${metrics.max_time?.toFixed(2) || 0}s`);
  console.log(`  Passed: ${metrics.passed || 0}`);
  console.log(`  Issues: ${metrics.issues || 0}`);
  console.log(`  Blocked: ${metrics.blocked || 0}`);

  console.log("\n============================================\n");
}
