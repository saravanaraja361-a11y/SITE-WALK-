import { chromium } from "playwright-core";

const browser = await chromium.launch({
  channel: "chrome",
  headless: true,
  args: ["--disable-blink-features=AutomationControlled"],
});
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  locale: "en-GB",
});
await context.route("**/*", route => {
  const req = route.request();
  const type = req.resourceType();
  const url = req.url().toLowerCase();
  const blocked = ["googletagmanager.com", "google-analytics.com", "doubleclick.net", "facebook.net", "tiktok.com", "bing.com", "hotjar.com", "contentsquare.net", "newrelic.com", "nr-data.net", "dynatrace.com"];
  if (type === "image" || type === "media" || type === "font" || blocked.some(d => url.includes(d))) return route.abort();
  return route.continue();
});
const urls = [
  "https://www.marksandspencer.com/en-fr/l/offers/sparks",
  "https://www.marksandspencer.com/en-fr/l/women",
  "https://www.marksandspencer.com/en-fr/l/women/new-in",
  "https://www.marksandspencer.com/en-fr/l/women/best-sellers",
  "https://www.marksandspencer.com/en-fr/l/women/all-womenswear",
  "https://www.marksandspencer.com/en-fr/l/women/coats-and-jackets",
];
let cursor = 0;
async function worker(id) {
  const page = await context.newPage();
  while (cursor < urls.length) {
    const url = urls[cursor++];
    const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
    const title = await page.title();
    const products = await page.evaluate(() => document.querySelectorAll('a[href*="/p/"]').length);
    console.log(JSON.stringify({ worker: id, status: res?.status() || 0, products, title, url: page.url() }));
  }
  await page.close();
}
await Promise.all([worker(1), worker(2)]);
await browser.close();
