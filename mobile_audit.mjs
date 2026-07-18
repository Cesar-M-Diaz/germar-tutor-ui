import { chromium, devices } from '@playwright/test';
const browser = await chromium.launch();
const phone = devices['iPhone 12'];
const ctx = await browser.newContext({ ...phone });
const page = await ctx.newPage();
page.setDefaultTimeout(15000);

const shots = [];
async function snap(name) { await page.screenshot({ path: `/tmp/m-${name}.png`, fullPage: false }); shots.push(name); }

// HOME
await page.goto('http://localhost:4321/', { waitUntil: 'networkidle' }).catch(()=>{});
await page.waitForTimeout(800); await snap('home');

// PRACTICE
await page.goto('http://localhost:4321/practice', { waitUntil: 'networkidle' }).catch(()=>{});
await page.waitForTimeout(800); await snap('practice');

// COMPREHENSION
await page.goto('http://localhost:4321/comprehension', { waitUntil: 'networkidle' }).catch(()=>{});
await page.waitForTimeout(800); await snap('comprehension');

// SESSION (lector + luego shadowing + drawer)
await page.goto('http://localhost:4321/session/2026-07-17/llm-hardware/', { waitUntil: 'networkidle' }).catch(()=>{});
await page.waitForTimeout(1500); await snap('session-reader');
// activar shadowing
await page.getByTestId('shadowing-toggle').click().catch(()=>{});
await page.waitForTimeout(800); await snap('session-shadowing');
// activar drawer
await page.getByTestId('assistant-toggle').click().catch(()=>{});
await page.waitForTimeout(800); await snap('session-shadowing-drawer');

console.log('capturas:', shots.join(', '));
await browser.close();
