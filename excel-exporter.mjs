import path from "node:path";
import ExcelJS from "exceljs";
import { getValidationStats } from "./two-phase-validator.mjs";
import { getPendingRules } from "./subcategory-discovery.mjs";

function addSheet(wb, name, rows, preferredCols) {
  const safeName = name.slice(0, 31).replace(/[*?:\\/\[\]]/g, "_");
  const ws = wb.addWorksheet(safeName, { views: [{ state: "frozen", ySplit: 1 }] });
  const cols = preferredCols?.length
    ? preferredCols
    : (rows[0] ? Object.keys(rows[0]) : ["Message"]);

  ws.columns = cols.map(c => ({
    header: c,
    key: c,
    width: Math.min(48, Math.max(14, String(c).length + 4)),
  }));

  const headerRow = ws.getRow(1);
  headerRow.font = { bold: true, color: { argb: "FFFFFFFF" } };
  headerRow.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF19324D" } };

  if (!rows.length) {
    ws.addRow({ [cols[0]]: "No records" });
    return;
  }

  for (const r of rows) {
    const out = {};
    for (const c of cols) out[c] = r[c] ?? "";
    ws.addRow(out);
  }
}

export async function exportConsolidatedExcel({
  label,
  date,
  batchOutDir,
  categoryRows,
  allProductIssues,
  allAiVisualIssues,
  allFilterIssues,
  all401,
  allCcIssues,
  allCmpIssues,
  allCountRows,
  allUncaptured,
  allZeroRows,
  runtimeErrors,
}) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "M&S AI-Powered Multi-Market Validator";
  wb.created = new Date();

  addSheet(wb, "Category Summary", categoryRows, [
    "Department", "Subcategory", "Market", "Status", "Displayed", "UniqueIDs",
    "Coverage", "Mismatches", "AIVisualIssues", "Duplicates", "FilterIssues", "HTTP401",
    "ContentCardIssues", "NewInIssues", "TimeSec", "URL", "Note",
  ]);
  addSheet(wb, "Product Issues", allProductIssues, [
    "mainCategory", "subcategory", "productName", "productID", "productURL", "status", "reason", "aiVisualStatus", "aiVisualReason", "PLP_URL",
  ]);
  addSheet(wb, "AI Visual Issues", allAiVisualIssues || [], [
    "mainCategory", "subcategory", "productName", "productID", "productURL", "aiVisualStatus", "aiVisualReason", "status", "reason", "PLP_URL",
  ]);
  addSheet(wb, "Filter Issues", allFilterIssues, [
    "mainCategory", "subcategory", "filterName", "filterValue", "count", "status", "reason", "PLP_URL",
  ]);
  addSheet(wb, "HTTP 401 Errors", all401, [
    "Main Category", "Subcategory", "Product Name", "Product ID", "Product URL",
  ]);
  addSheet(wb, "Content Card Issues", allCcIssues, [
    "market", "department", "subcategory", "cardHeading", "ctaText", "cardLink", "status", "reason",
  ]);
  addSheet(wb, "New In Comparison", allCmpIssues, [
    "Status", "Product Name", "Product ID", "Source Market", "Reason", "Product URL",
  ]);
  addSheet(wb, "Count Validation", allCountRows);
  addSheet(wb, "Uncaptured Cards", allUncaptured);
  addSheet(wb, "Zero-Link Cards", allZeroRows, ["Department", "Subcategory", "Card", "Text"]);
  addSheet(wb, "Runtime & WAF Errors", runtimeErrors, ["Type", "URL", "Message"]);

  // Add new sheets for Phase 1 & Phase 2 data
  try {
    const validationStats = getValidationStats();
    addSheet(wb, "Validation Statistics", [
      {
        Total: validationStats.total,
        Match: validationStats.match,
        Mismatch: validationStats.mismatch,
        Uncertain: validationStats.uncertain,
        Pending: validationStats.pending,
        "Rule Engine Coverage": validationStats.total > 0 ? ((validationStats.match / validationStats.total) * 100).toFixed(1) + "%" : "0%",
      }
    ], ["Total", "Match", "Mismatch", "Uncertain", "Pending", "Rule Engine Coverage"]);
  } catch (err) {
    console.warn("[Excel Export] Could not get validation stats:", err.message);
  }

  try {
    const pendingRules = getPendingRules();
    const pendingRulesRows = pendingRules.map(r => ({
      Department: r.department,
      Subcategory: r.subcategory,
      Status: r.status,
      "Allow Types": r.draftRule.allow ? r.draftRule.allow.join(", ") : "N/A",
      "Deny Types": r.draftRule.deny ? r.draftRule.deny.join(", ") : "N/A",
      "Accept Any": r.draftRule.acceptAny ? "Yes" : "No",
      Rationale: r.rationale,
      "Created At": r.created_at,
    }));
    addSheet(wb, "Pending Rules", pendingRulesRows, [
      "Department", "Subcategory", "Status", "Allow Types", "Deny Types", "Accept Any", "Rationale", "Created At",
    ]);
  } catch (err) {
    console.warn("[Excel Export] Could not get pending rules:", err.message);
  }

  const outPath = path.join(batchOutDir, `MNS_${label}_Consolidated_Report_${date}.xlsx`);
  await wb.xlsx.writeFile(outPath);
  console.log(`[CONSOLIDATED EXCEL REPORT] ${outPath}`);
  return outPath;
}
