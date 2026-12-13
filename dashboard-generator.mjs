/**
 * HTML Dashboard Generator
 * 
 * Generates an interactive HTML dashboard with charts and statistics
 * for validation results.
 */

import fs from "node:fs";
import path from "node:path";
import { getValidationStats } from "./two-phase-validator.mjs";
import { getPendingRules } from "./subcategory-discovery.mjs";
import { getRuleEngineStats } from "./rule-engine.mjs";

export function generateDashboardHtml(results, options = {}) {
  const { label = "FR", date = new Date().toISOString().slice(0, 10) } = options;

  const validationStats = getValidationStats();
  const ruleEngineStats = getRuleEngineStats();
  const pendingRules = getPendingRules();

  const totalCategories = results.length;
  const passedCategories = results.filter(r => (r.status || "") === "PASS").length;
  const issueCategories = results.filter(r => (r.status || "") === "ISSUES").length;
  const blockedCategories = results.filter(r => (r.status || "") === "WAF_BLOCKED").length;

  const totalMismatches = results.reduce((sum, r) => sum + (r.mismatches || 0), 0);
  const total401 = results.reduce((sum, r) => sum + (r.http401 || 0), 0);

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>M&S Validation Dashboard - ${label}</title>
  <script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.0/dist/chart.umd.min.js"></script>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #f5f5f5; padding: 20px; }
    .container { max-width: 1400px; margin: 0 auto; }
    .header { background: linear-gradient(135deg, #19324d 0%, #2c5282 100%); color: white; padding: 30px; border-radius: 10px; margin-bottom: 30px; }
    .header h1 { font-size: 28px; margin-bottom: 10px; }
    .header p { opacity: 0.9; }
    .stats-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(250px, 1fr)); gap: 20px; margin-bottom: 30px; }
    .stat-card { background: white; padding: 25px; border-radius: 10px; box-shadow: 0 2px 10px rgba(0,0,0,0.1); }
    .stat-card h3 { font-size: 14px; color: #666; margin-bottom: 10px; text-transform: uppercase; letter-spacing: 0.5px; }
    .stat-card .value { font-size: 36px; font-weight: bold; color: #19324d; }
    .stat-card .value.success { color: #38a169; }
    .stat-card .value.warning { color: #d69e2e; }
    .stat-card .value.error { color: #e53e3e; }
    .charts-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(400px, 1fr)); gap: 20px; margin-bottom: 30px; }
    .chart-card { background: white; padding: 25px; border-radius: 10px; box-shadow: 0 2px 10px rgba(0,0,0,0.1); }
    .chart-card h3 { font-size: 18px; margin-bottom: 20px; color: #19324d; }
    .table-card { background: white; padding: 25px; border-radius: 10px; box-shadow: 0 2px 10px rgba(0,0,0,0.1); margin-bottom: 30px; }
    .table-card h3 { font-size: 18px; margin-bottom: 20px; color: #19324d; }
    table { width: 100%; border-collapse: collapse; }
    th, td { padding: 12px; text-align: left; border-bottom: 1px solid #e2e8f0; }
    th { background: #f7fafc; font-weight: 600; color: #4a5568; }
    tr:hover { background: #f7fafc; }
    .status-pass { color: #38a169; font-weight: 600; }
    .status-issues { color: #d69e2e; font-weight: 600; }
    .status-error { color: #e53e3e; font-weight: 600; }
    .status-unknown { color: #718096; font-weight: 600; }
    .badge { display: inline-block; padding: 4px 8px; border-radius: 4px; font-size: 12px; font-weight: 600; }
    .badge-success { background: #c6f6d5; color: #22543d; }
    .badge-warning { background: #fefcbf; color: #744210; }
    .badge-error { background: #fed7d7; color: #742a2a; }
    .footer { text-align: center; color: #666; margin-top: 30px; padding: 20px; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1>M&S Validation Dashboard</h1>
      <p>Market: ${label} | Date: ${date} | Categories: ${totalCategories}</p>
    </div>

    <div class="stats-grid">
      <div class="stat-card">
        <h3>Total Categories</h3>
        <div class="value">${totalCategories}</div>
      </div>
      <div class="stat-card">
        <h3>Passed</h3>
        <div class="value success">${passedCategories}</div>
      </div>
      <div class="stat-card">
        <h3>Issues</h3>
        <div class="value warning">${issueCategories}</div>
      </div>
      <div class="stat-card">
        <h3>Blocked</h3>
        <div class="value error">${blockedCategories}</div>
      </div>
      <div class="stat-card">
        <h3>Total Mismatches</h3>
        <div class="value">${totalMismatches}</div>
      </div>
      <div class="stat-card">
        <h3>HTTP 401 Errors</h3>
        <div class="value">${total401}</div>
      </div>
      <div class="stat-card">
        <h3>Rule Engine Coverage</h3>
        <div class="value success">${ruleEngineStats.totalRules} rules</div>
      </div>
      <div class="stat-card">
        <h3>Pending Rules</h3>
        <div class="value warning">${pendingRules.length}</div>
      </div>
    </div>

    <div class="charts-grid">
      <div class="chart-card">
        <h3>Category Status Distribution</h3>
        <canvas id="statusChart"></canvas>
      </div>
      <div class="chart-card">
        <h3>Validation Statistics</h3>
        <canvas id="validationChart"></canvas>
      </div>
    </div>

    <div class="table-card">
      <h3>Category Results</h3>
      <table>
        <thead>
          <tr>
            <th>Department</th>
            <th>Subcategory</th>
            <th>Status</th>
            <th>Displayed</th>
            <th>Mismatches</th>
            <th>HTTP 401</th>
            <th>Time (s)</th>
          </tr>
        </thead>
        <tbody>
          ${results.map(r => `
            <tr>
              <td>${r.department || ""}</td>
              <td>${r.plp || ""}</td>
              <td><span class="status-${(r.status || "unknown").toLowerCase()}">${r.status || "UNKNOWN"}</span></td>
              <td>${r.expected || 0}</td>
              <td>${r.mismatches || 0}</td>
              <td>${r.http401 || 0}</td>
              <td>${r.elapsedSec || 0}</td>
            </tr>
          `).join("")}
        </tbody>
      </table>
    </div>

    ${pendingRules.length > 0 ? `
    <div class="table-card">
      <h3>Pending Rules for Review</h3>
      <table>
        <thead>
          <tr>
            <th>Department</th>
            <th>Subcategory</th>
            <th>Status</th>
            <th>Rationale</th>
            <th>Created At</th>
          </tr>
        </thead>
        <tbody>
          ${pendingRules.map(r => `
            <tr>
              <td>${r.department}</td>
              <td>${r.subcategory}</td>
              <td><span class="badge badge-warning">${r.status}</span></td>
              <td>${r.rationale || ""}</td>
              <td>${r.created_at}</td>
            </tr>
          `).join("")}
        </tbody>
      </table>
    </div>
    ` : ""}

    <div class="footer">
      <p>Generated by M&S AI-Powered Multi-Market Validator | Phase 1 & 2 Optimizations</p>
    </div>
  </div>

  <script>
    // Status Chart
    const statusCtx = document.getElementById('statusChart').getContext('2d');
    new Chart(statusCtx, {
      type: 'doughnut',
      data: {
        labels: ['Passed', 'Issues', 'Blocked'],
        datasets: [{
          data: [${passedCategories}, ${issueCategories}, ${blockedCategories}],
          backgroundColor: ['#38a169', '#d69e2e', '#e53e3e'],
          borderWidth: 0
        }]
      },
      options: {
        responsive: true,
        plugins: {
          legend: { position: 'bottom' }
        }
      }
    });

    // Validation Chart
    const validationCtx = document.getElementById('validationChart').getContext('2d');
    new Chart(validationCtx, {
      type: 'bar',
      data: {
        labels: ['Match', 'Mismatch', 'Uncertain', 'Pending'],
        datasets: [{
          label: 'Products',
          data: [${validationStats.match}, ${validationStats.mismatch}, ${validationStats.uncertain}, ${validationStats.pending}],
          backgroundColor: ['#38a169', '#e53e3e', '#d69e2e', '#a0aec0'],
          borderWidth: 0
        }]
      },
      options: {
        responsive: true,
        plugins: {
          legend: { display: false }
        },
        scales: {
          y: { beginAtZero: true }
        }
      }
    });
  </script>
</body>
</html>`;

  return html;
}

export function saveDashboard(html, outputPath) {
  fs.writeFileSync(outputPath, html, "utf8");
  console.log(`[Dashboard] Saved to ${outputPath}`);
  return outputPath;
}
