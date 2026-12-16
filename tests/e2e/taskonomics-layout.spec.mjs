import { expect, test } from '@playwright/test';

// Measure the built controls after layout, including labels translated onto
// multiple lines. Compare peers only when the editor has room for columns.
async function checkEditor(page, width) {
  await page.setViewportSize({ width, height: 900 });
  const problems = await page.locator('.taskonomics').evaluate(async root => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const visible = (selector, parent = root) =>
      [...parent.querySelectorAll(selector)].filter(el => el.getClientRects().length);
    const failures = [];
    const rect = e => e.getBoundingClientRect();
    const controls = visible('.inputs-column :is(select, input[type="text"])');
    const height = rect(root.querySelector('#currency')).height;
    if (height < 40 || controls.length < 25) failures.push('missing or undersized controls');
    for (const control of controls) {
      const box = rect(control);
      if (Math.abs(box.height - height) > 1) failures.push(control.id + ' has a different height');
      if (box.x < 0 || box.right > document.documentElement.clientWidth + 1) failures.push(control.id + ' outside viewport');
    }
    function pair(group, selector) {
      const [a, b] = visible(selector, group);
      if (!a || !b) {
        failures.push('missing ' + selector);
        return;
      }
      const x = rect(a);
      const y = rect(b);
      if (x.right <= y.left || y.right <= x.left) {
        if (Math.abs(x.top - y.top) > 1) failures.push('misaligned ' + selector);
      } else if (y.top - x.bottom < 6) failures.push('overlapping or touching ' + selector);
    }
    const model = root.querySelector('.inference-charge-grid');
    pair(model, '.inference-token-charge > div:not(.inference-price) input');
    pair(model, '.inference-price input');
    pair(model, '.price-unit select');
    for (const unit of visible('.price-unit select', model)) {
      const amount = visible('input', unit.closest('.inference-price'))[0];
      if (rect(unit).top - rect(amount).bottom < 6) failures.push('price touches unit');
    }
    for (const section of visible('.known-cost-fields')) pair(section, 'select, input');
    for (const section of visible('.labor-fields')) pair(section, 'input');
    for (const section of visible('.labor-rate-controls')) {
      pair(section, 'select, output, input');
      const shared = visible('.labor-shared-rate', section)[0];
      if (shared && rect(shared.querySelector('output')).top <= rect(shared.querySelector('span')).bottom) {
        failures.push('shared rate touches its caption');
      }
    }
    for (const section of visible('.service-usage-fields')) {
      pair(section, '.service-quantity-grid > .field-with-error:first-child input, .service-rate-grid input');
    }
    pair(root.querySelector('.effects-fields'), 'input');
    if (document.documentElement.scrollWidth > document.documentElement.clientWidth) failures.push('horizontal overflow');
    return failures;
  });
  expect(problems, `monthly editor at ${width}px`).toEqual([]);
}

for (const locale of ['es', 'en']) {
  test(`${locale} fields keep consistent heights, spacing and alignment across editor widths`, async ({ page }) => {
    await page.goto((locale === 'es' ? '/es/' : '/') + 'taskonomics/?mode=monthly');
    const rows = page.locator('.cost-row');
    await expect(rows).toHaveCount(8);
    for (const row of await rows.all()) {
      const button = row.locator('.calculate-button').first();
      if (await button.isVisible()) await button.click();
    }
    for (const width of [320, 390, 600, 680, 681, 768, 900, 960, 1030, 1081, 1320]) {
      await checkEditor(page, width);
    }
    const corrections = page.locator('.labor-entry').filter({ has: page.locator('.labor-work-type') });
    await corrections.locator('.labor-rate-select select').selectOption('custom');
    await corrections.locator('.labor-fields:visible input:visible').first().fill('-1');
    await page.keyboard.press('Tab');
    await expect(corrections.locator('.field-error:visible').first()).toBeVisible();
    await checkEditor(page, 960);
    await checkEditor(page, 390);

    // Changing the prompt band can expose a long, field-specific validation message.
    await page.setViewportSize({ width: 1320, height: 980 });
    const model = page.locator('.inference-entry').first();
    await model.locator('select[id$="-model"]').selectOption('anthropic.claude-haiku-5-5');
    await model.locator('input[id*="-inputAverage-"]:visible').fill('125000');
    const price = model.locator('.pricing-option-field select');
    const message = model.locator('.pricing-option-field [role="alert"]');
    await expect(message).toBeVisible();
    for (const width of [1320, 320]) {
      await page.setViewportSize({ width, height: 900 });
      const selectBox = await price.boundingBox();
      const errorBox = await message.boundingBox();
      expect(errorBox.x).toBeCloseTo(selectBox.x, 0);
      expect(errorBox.y).toBeGreaterThan(selectBox.y + selectBox.height);
    }
  });
}
