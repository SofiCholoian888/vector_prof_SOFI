// Это скрипт, а не unit-тест: под `node --test` его нельзя запускать без браузера и стенда.
if (process.env.NODE_TEST_CONTEXT) {
  console.log('responsive-smoke.mjs — скрипт: node tests/responsive-smoke.mjs (нужен запущенный фронтенд)');
  process.exit(0);
}

import { chromium, firefox, webkit } from 'playwright';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const browserName = process.env.TEST_BROWSER || 'chromium';
const engine = { chromium, firefox, webkit }[browserName];
if (!engine) throw new Error('Unsupported browser');
const axe = process.env.TEST_AXE === 'true' ? require.resolve('axe-core/axe.min.js') : null;
const accessibility = [];
import { mkdir, writeFile } from 'node:fs/promises';

/**
 * FE-11: адаптивность + состояния ожидания и ошибок.
 *
 * Проверяем главную, выбор диагностики, начальное состояние PDF и форму входа.
 * Сценарии анкеты, результатов и ошибок проверяются отдельными E2E; этот smoke
 * использует изолированный Backend и не подменяет production-приёмку.
 */
const base = (process.env.TEST_BASE_URL || 'http://127.0.0.1:3001').replace(/\/$/, '');
const accountPath = process.env.TEST_ACCOUNT_PATH || '/account';
const viewports = [
  [320, 568], [360, 800], [375, 667], [390, 844], [430, 932], [768, 1024],
  [1024, 768], [1280, 720], [1366, 768], [1440, 900], [1920, 1080], [2560, 1440],
].map(([width, height]) => ({ width, height }));
const sizes = viewports.map(v => v.width);
const failures = [];
await mkdir('test-results/responsive', { recursive: true });
// В песочнице без браузера скрипт запускается только через `node --test` по ошибке:
// сообщаем об этом понятно и выходим, не маскируя отсутствие браузера под провал вёрстки.
const browser = await engine.launch({
  headless: true,
  ...(browserName === 'chromium' && process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}),
});

/** Переполнение по горизонтали и «лишние» элементы шире вьюпорта. */
async function overflow(page) {
  return page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    scroll: document.documentElement.scrollWidth,
    wide: [...document.querySelectorAll('body *')].filter((el) => {
      const r = el.getBoundingClientRect();
      const st = getComputedStyle(el);
      return r.width > 0 && r.left < innerWidth + 100 && r.right > innerWidth + 3 &&
        st.position !== 'fixed' && st.position !== 'absolute';
    }).slice(0, 8).map((el) => ({ tag: el.tagName, className: String(el.className).slice(0, 80) })),
  }));
}

/**
 * Тач-цели: текстовая кнопка ниже 24 px по высоте — повод для FE-11
 * («неверные размеры кнопок»). Иконочные кнопки без текста не проверяем.
 */
async function smallButtons(page) {
  return page.evaluate(() => [...document.querySelectorAll('button')].filter((el) => {
    const label = (el.textContent || '').trim();
    if (!label) return false;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    if (getComputedStyle(el).visibility === 'hidden') return false;
    return r.height < 24;
  }).slice(0, 8).map((el) => ({ text: (el.textContent || '').trim().slice(0, 40), h: Math.round(el.getBoundingClientRect().height) })));
}

async function check(page, width, label, { buttons = true } = {}) {
  const dims = await overflow(page);
  if (axe) {
    await page.addScriptTag({ path: axe });
    const result = await page.evaluate(async () => window.axe.run({ runOnly: { type: 'tag', values: ['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa'] } }));
    for (const violation of result.violations) failures.push(`${width}: ${label} WCAG ${violation.id} (${violation.impact ?? 'unknown'})`);
    accessibility.push({ width, screen: label, violations: result.violations.map(v => ({id:v.id,impact:v.impact,nodes:v.nodes.map(n=>({target:n.target,summary:n.failureSummary}))})), incomplete: result.incomplete.map(v=>v.id) });
  }
  const errorBanner = page.getByText(/Ошибка сервера 5\d\d|Не удалось проверить состояние входа/);
  if (await errorBanner.first().isVisible()) failures.push(`${width}: ${label} неожиданное сообщение об ошибке`);
  if (dims.scroll > dims.viewport + 3) failures.push(`${width}: ${label} горизонтальный скролл ${JSON.stringify(dims)}`);
  if (buttons && width <= 430) {
    const small = await smallButtons(page);
    if (small.length) failures.push(`${width}: ${label} мелкие кнопки ${JSON.stringify(small)}`);
  }
}

for (const viewport of viewports) {
  const { width } = viewport;
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push('console: ' + message.text()); });
  page.on('response', response => {
    const url = new URL(response.url());
    if (url.origin !== new URL(base).origin || response.status() < 400) return;
    if (response.status() === 401 && url.pathname === '/api/auth/me') return;
    errors.push(`HTTP ${response.status()} ${url.pathname}`);
  });
  page.on('requestfailed', request => {
    const url = new URL(request.url());
    const reason = request.failure()?.errorText;
    if (url.origin === new URL(base).origin && !['net::ERR_ABORTED','NS_BINDING_ABORTED','cancelled'].includes(reason))
      errors.push(`failed request ${url.pathname}: ${reason}`);
  });
  try {
    const response = await page.goto(base, { waitUntil: 'networkidle', timeout: 30000 });
    if (!response?.ok()) failures.push(`${width}: главная HTTP ${response?.status()}`);
    await page.screenshot({ path: `test-results/responsive/home-${width}.png`, fullPage: true });
    await check(page, width, 'главная');
    const hero = page.locator('.hero-image img');
    if (await hero.count() !== 1 || !(await hero.evaluate(img => img.complete && img.naturalWidth > 0 && (img.currentSrc.includes('hero-clean.png') || img.getAttribute('src')?.includes('hero-clean.png'))))) failures.push(`${width}: чистый баннер не загружен`);

    // Внутренние экраны: старт, анкета, ожидание и ошибка распознавания.
    const nav = page.getByRole('button', { name: /начать|выбрать класс|начать маршрут/i }).first();
    if (!(await nav.count())) failures.push(`${width}: нет действия начала диагностики`);
    else {
      await nav.click({ timeout: 5000 });
      await page.waitForTimeout(400);
      await page.screenshot({ path: `test-results/responsive/start-${width}.png`, fullPage: true });
      await check(page, width, 'три входа');

      // Три входа: все обязательные сценарии представлены краткими карточками.
      const entries = await page.locator('.start-entry').count();
      if (entries !== 3) failures.push(`${width}: ожидалось три карточки входа (${entries})`);
      if (await page.evaluate(() => window.scrollY) > 3) failures.push(`${width}: самопроизвольная прокрутка после перехода`);
    }

    // Начальное состояние импорта PDF, без отправки документа.
    const importEntry = page.getByRole('button', { name: /Загрузить PDF|импорт/i }).first();
    if (!(await importEntry.count())) failures.push(`${width}: нет перехода к импорту PDF`);
    else {
      await importEntry.click({ timeout: 5000 });
      await page.waitForTimeout(300);
      await page.screenshot({ path: `test-results/responsive/import-${width}.png`, fullPage: true });
      await check(page, width, 'импорт PDF');
    }

    // /account — своя страница с формой входа.
    const account = await page.goto(`${base}${accountPath}`, { waitUntil: 'networkidle', timeout: 30000 });
    if (!account?.ok()) failures.push(`${width}: кабинет HTTP ${account?.status()}`);
    await page.screenshot({ path: `test-results/responsive/account-${width}.png`, fullPage: true });
    await check(page, width, 'кабинет', { buttons: false });
    const forms = await page.locator('.account-shell input:visible').count();
    if (forms === 0) failures.push(`${width}: в кабинете нет видимых полей формы`);

    for (const [path, title] of [['/how-it-works','как это работает'], ['/about','о проекте']]) {
      const response = await page.goto(base + path, { waitUntil: 'networkidle', timeout: 30000 });
      if (!response?.ok()) failures.push(`${width}: ${title} HTTP ${response?.status()}`);
      await page.screenshot({ path: `test-results/responsive/${path.slice(1)}-${width}.png`, fullPage: true });
      await check(page, width, title);
    }

    if (errors.length) failures.push(`${width}: JS-ошибки ${errors.join(' | ')}`);
  } catch (error) {
    failures.push(`${width}: ${error.message}`);
  } finally {
    await page.close();
  }
}
await browser.close();
await writeFile('test-results/responsive/report.json', JSON.stringify({ sizes, viewports, browser: browserName, accessibility, sha: process.env.GITHUB_SHA ?? null, environment: base, failures }, null, 2));
// Сначала причины — по ним CI строит аннотацию, полный отчёт остаётся в файле.
if (failures.length) {
  console.log('ПРОВАЛЫ (' + failures.length + '):');
  for (const failure of failures) console.log('  - ' + failure);
}
console.log(JSON.stringify({ sizes, checked: sizes.length, failures: failures.length }, null, 2));
if (failures.length) process.exitCode = 1;
