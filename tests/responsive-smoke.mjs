// Это скрипт, а не unit-тест: под `node --test` его нельзя запускать без браузера и стенда.
if (process.env.NODE_TEST_CONTEXT) {
  console.log('responsive-smoke.mjs — скрипт: node tests/responsive-smoke.mjs (нужен запущенный фронтенд)');
  process.exit(0);
}

import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';

/**
 * FE-11: адаптивность + состояния ожидания и ошибок.
 *
 * Проходим не только главную и /account, но и внутренние экраны (старт → анкета →
 * результат → профиль профессии) на узких и широких ширинах, а также состояния
 * ожидания/ошибки/недоступного импорта, которые нельзя получить на главной.
 */
const base = (process.env.TEST_BASE_URL || 'http://127.0.0.1:3001').replace(/\/$/, '');
const accountPath = process.env.TEST_ACCOUNT_PATH || '/account';
const sizes = [320, 375, 390, 430, 768, 1024, 1280, 1440, 1920, 2560];
const failures = [];
await mkdir('test-results/responsive', { recursive: true });
// В песочнице без браузера скрипт запускается только через `node --test` по ошибке:
// сообщаем об этом понятно и выходим, не маскируя отсутствие браузера под провал вёрстки.
const browser = await chromium.launch({
  headless: true,
  ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}),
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
  if (dims.scroll > dims.viewport + 3) failures.push(`${width}: ${label} горизонтальный скролл ${JSON.stringify(dims)}`);
  if (buttons && width <= 430) {
    const small = await smallButtons(page);
    if (small.length) failures.push(`${width}: ${label} мелкие кнопки ${JSON.stringify(small)}`);
  }
}

for (const width of sizes) {
  const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    const response = await page.goto(base, { waitUntil: 'networkidle', timeout: 30000 });
    if (!response?.ok()) failures.push(`${width}: главная HTTP ${response?.status()}`);
    await page.screenshot({ path: `test-results/responsive/home-${width}.png`, fullPage: true });
    await check(page, width, 'главная');

    // Внутренние экраны: старт, анкета, ожидание и ошибка распознавания.
    const nav = page.getByRole('button', { name: /начать|выбрать класс|начать маршрут/i }).first();
    if (await nav.count()) {
      await nav.click({ timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(400);
      await page.screenshot({ path: `test-results/responsive/start-${width}.png`, fullPage: true });
      await check(page, width, 'три входа');

      // Три входа: у каждого объяснение, ожидаемый результат и дальнейшие шаги.
      const entries = await page.locator('.start-entry').count();
      if (entries < 3) failures.push(`${width}: на экране входов меньше трёх карточек (${entries})`);
    }

    // Состояние ошибки: импорт PDF при недоступном API.
    await page.route('**/api/diagnostics/import**', (route) => route.fulfill({
      status: 422,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'not_bvb_document' }),
    }));
    await page.goto(base, { waitUntil: 'networkidle', timeout: 30000 });
    const importEntry = page.getByRole('button', { name: /Загрузить PDF|импорт/i }).first();
    if (await importEntry.count()) {
      await importEntry.click({ timeout: 5000 }).catch(() => {});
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

    if (errors.length) failures.push(`${width}: JS-ошибки ${errors.join(' | ')}`);
  } catch (error) {
    failures.push(`${width}: ${error.message}`);
  } finally {
    await page.close();
  }
}
await browser.close();
await writeFile('test-results/responsive/report.json', JSON.stringify({ sizes, failures }, null, 2));
// Сначала причины — по ним CI строит аннотацию, полный отчёт остаётся в файле.
if (failures.length) {
  console.log('ПРОВАЛЫ (' + failures.length + '):');
  for (const failure of failures) console.log('  - ' + failure);
}
console.log(JSON.stringify({ sizes, checked: sizes.length, failures: failures.length }, null, 2));
if (failures.length) process.exitCode = 1;
