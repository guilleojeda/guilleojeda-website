import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test.describe('estimate modes:', () => {
  const names = ['AI model usage', 'Finding information', 'Infrastructure', 'Automated checks', 'Human work', 'Corrections & fallback', 'Downstream consequences', 'Additional costs'];
  const amount = (page: Page, name: string) => page.getByRole('group', { name, exact: true }).getByRole('spinbutton', { name: /^(?:Cost per task|Cost per month|Amount|Quick estimate)$/i });

  test('task-only copy and actual PNGs include Additional costs without inventing monthly counts', async ({ page, context }, info) => {
    await page.goto('/taskonomics/');
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
    await page.getByRole('button', { name: 'Start blank', exact: true }).click();
    await expect(page.getByRole('radio', { name: 'Per task', exact: true })).toBeChecked();
    for (const name of names) await amount(page, name).fill(name === 'AI model usage' ? '1' : name === 'Additional costs' ? '0.000075' : '0');
    await page.getByRole('spinbutton', { name: 'Acceptance (%)', exact: true }).fill('80');
    await expect(output(page, 'Cost per accepted task')).toHaveText('$1.25');
    await results(page).getByRole('button', { name: 'Copy estimate', exact: true }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('$0.000075');
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toContain('80%');
    expect(copied).toContain('Additional costs');
    expect(copied).not.toMatch(/(?:Tasks per month|Work items|Monthly cost):\s*\d|Monthly cost:\s*\$/i);
    await downloadScorecard(page, info, 'task-only-additional.png');
    await openWhatIf(page);
    await results(page).getByRole('button', { name: 'Model cost −50%', exact: true }).click();
    await results(page).getByRole('button', { name: 'Custom comparison', exact: true }).click();
    const acceptance = results(page).getByRole('slider', { name: 'Hypothetical acceptance (%)', exact: true });
    await acceptance.press('Home');
    await acceptance.press('ArrowRight');
    await expect(output(page, 'Hypothetical cost per accepted task')).toHaveText('$50.01');
    await downloadScorecard(page, info, 'task-only-hypothetical.png');
    await selectMonthly(page);
    await accepted(page).fill('5');
    await expect(output(page, 'Cost per accepted task')).toHaveText('—');
    await expect(results(page).locator('details.what-if')).toHaveJSProperty('open', true);
    await page.getByRole('radio', { name: 'Per task', exact: true }).check();
    const actualRate = page.getByRole('spinbutton', { name: 'Acceptance (%)', exact: true });
    await actualRate.fill('80');
    await expect(output(page, 'Hypothetical cost per accepted task')).toHaveText('$50.01');
    await actualRate.fill('0');
    await expect(output(page, 'Cost per accepted task')).toHaveText('—');
    await downloadScorecard(page, info, 'task-only-zero-acceptance.png');
  });

  test('monthly copy and PNG describe expected counts and keep the same economics after toggling', async ({ page, context }, info) => {
    await page.goto('/taskonomics/');
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
    await page.getByRole('button', { name: 'Start blank', exact: true }).click();
    for (const name of names) await amount(page, name).fill(name === 'AI model usage' ? '1' : '0');
    await page.getByRole('spinbutton', { name: 'Acceptance (%)', exact: true }).fill('80');
    await page.getByRole('radio', { name: 'Monthly', exact: true }).click();
    await page.getByRole('spinbutton', { name: 'Tasks per month', exact: true }).fill('1000');
    const basis = page.getByRole('group', { name: 'Additional costs', exact: true }).getByRole('combobox', { name: /^(?:Cost|Amount) basis$/i });
    const option = await basis.getByRole('option', { name: /(?:per month|\/month)$/i }).getAttribute('value');
    if (option === null) throw new Error('The monthly cost basis must be selectable.');
    await basis.selectOption(option);
    await amount(page, 'Additional costs').fill('200');
    await expect(output(page, 'Monthly cost')).toHaveText('$1,200.00');
    await expect(output(page, 'Cost per accepted task')).toHaveText('$1.50');
    await results(page).getByRole('button', { name: 'Copy estimate', exact: true }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('$1,200.00');
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toMatch(/Expected accepted tasks(?: per |\/)month[^\n]*800/i);
    await downloadScorecard(page, info, 'monthly-mixed-costs.png');
    await page.getByRole('radio', { name: 'Per task', exact: true }).click();
    await expect(output(page, 'Cost per accepted task')).toHaveText('$1.50');
    await downloadScorecard(page, info, 'per-task-mixed-costs.png');
  });

  test('copy and real PNGs retain authored consequence rates, remediation bills, bases and shares', async ({ page, context }, info) => {
    await captureScorecardText(page);
    await page.goto('/taskonomics/');
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
    await page.getByRole('button', { name: 'Start blank', exact: true }).click();
    for (const name of names) await amount(page, name).fill('0');
    await page.getByRole('spinbutton', { name: 'Acceptance (%)', exact: true }).fill('100');
    await selectMonthly(page);
    await page.getByRole('spinbutton', { name: 'Tasks per month', exact: true }).fill('100');

    const category = page.getByRole('group', { name: 'Downstream consequences', exact: true });
    await category.getByRole('button', { name: 'Add items', exact: true }).click();
    const consequence = category.getByRole('group', { name: 'Consequence 1', exact: true });
    await consequence.getByRole('spinbutton', { name: 'Actual / expected incidents per task', exact: true }).fill('1');
    await consequence.getByRole('spinbutton', { name: 'Incremental cost per incident', exact: true }).fill('1');
    await consequence.getByRole('spinbutton', { name: 'Additional remediation cost per month', exact: true }).fill('200');
    await expect(output(page, 'Monthly cost')).toHaveText('$300.00');

    const readClipboard = () => page.evaluate(() => navigator.clipboard.readText());
    const copy = results(page).getByRole('button', { name: 'Copy estimate', exact: true });
    await copy.click();
    await expect.poll(readClipboard).toContain('incremental cost $1 per incident');
    const firstCopy = await readClipboard();
    expect(firstCopy).toContain('incidents 1 per task');
    expect(firstCopy).toContain('remediation $200 per month');
    await resetScorecardText(page);
    const firstPng = await downloadScorecard(page, info, 'consequences-one-dollar.png');
    const firstPngText = await scorecardText(page);
    expect(firstPngText).toContain('incremental cost $1 per incident');
    expect(firstPngText).toContain('remediation $200 per month');

    await consequence.getByRole('spinbutton', { name: 'Incremental cost per incident', exact: true }).fill('0.5');
    await consequence.getByRole('spinbutton', { name: 'Additional remediation cost per month', exact: true }).fill('250');
    await expect(output(page, 'Monthly cost')).toHaveText('$300.00');
    await copy.click();
    await expect.poll(readClipboard).toContain('incremental cost $0.5 per incident');
    const secondCopy = await readClipboard();
    expect(secondCopy).toContain('remediation $250 per month');
    expect(secondCopy).not.toBe(firstCopy);
    await resetScorecardText(page);
    const secondPng = await downloadScorecard(page, info, 'consequences-fifty-cents.png');
    const secondPngText = await scorecardText(page);
    expect(secondPngText).toContain('incremental cost $0.5 per incident');
    expect(secondPngText).toContain('remediation $250 per month');
    expect(Buffer.compare(await readFile(firstPng), await readFile(secondPng))).not.toBe(0);

    await page.getByRole('spinbutton', { name: 'Tasks per month', exact: true }).fill('200');
    await expect(output(page, 'Monthly cost')).toHaveText('$350.00');
    await consequence.getByRole('spinbutton', { name: 'Incremental cost per incident', exact: true }).fill('1');
    await consequence.getByRole('spinbutton', { name: 'Additional remediation cost per month', exact: true }).fill('200');
    await expect(output(page, 'Monthly cost')).toHaveText('$400.00');
    await consequence.locator('summary').filter({ hasText: /^Allocate a shared cost$/ }).click();
    await consequence.getByRole('spinbutton', { name: 'Share attributable to this workload (%)', exact: true }).fill('50');
    await expect(output(page, 'Monthly cost')).toHaveText('$200.00');
    await copy.click();
    await expect.poll(readClipboard).toContain('Workload share 50%.');
    await resetScorecardText(page);
    await downloadScorecard(page, info, 'consequences-shared-workload.png');
    const sharedPngText = await scorecardText(page);
    expect(sharedPngText).toContain('incremental cost $1 per incident');
    expect(sharedPngText).toContain('remediation $200 per month');
    expect(sharedPngText).toContain('Workload share 50%.');
  });

  test('unknown volume omits monthly zero totals and breakdown in both views and real PNGs', async ({ page, context }, info) => {
    await captureScorecardText(page);
    await page.goto('/taskonomics/');
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
    await page.getByRole('button', { name: 'Start blank', exact: true }).click();
    for (const name of names) await amount(page, name).fill('0');
    await page.getByRole('spinbutton', { name: 'Acceptance (%)', exact: true }).fill('80');
    await expect(output(page, 'Cost per accepted task')).toHaveText('$0.00');

    const readClipboard = () => page.evaluate(() => navigator.clipboard.readText());
    const copy = results(page).getByRole('button', { name: 'Copy estimate', exact: true });
    await copy.click();
    await expect.poll(readClipboard).toContain('Cost per accepted task: $0.00');
    expect(await readClipboard()).not.toMatch(/(?:Tasks per month|Monthly cost):/i);
    await resetScorecardText(page);
    await downloadScorecard(page, info, 'zero-task-costs-no-volume-task-view.png');
    let imageText = await scorecardText(page);
    expect(imageText).not.toContain('MONTHLY COST');
    expect(imageText).not.toContain('Cost breakdown · per month');
    expect(imageText).not.toMatch(/Tasks per month:/);

    await selectMonthly(page);
    await expect(page.getByRole('spinbutton', { name: 'Tasks per month', exact: true })).toHaveValue('');
    await expect(output(page, 'Monthly cost')).toHaveCount(0);
    await expect(results(page).getByRole('group', { name: 'Where the cost goes', exact: true })).toContainText('Complete all cost entries to see the mix.');
    await expect(output(page, 'AI model usage share')).toHaveCount(0);
    await copy.click();
    await expect.poll(readClipboard).toContain('Cost per accepted task: $0.00');
    expect(await readClipboard()).not.toMatch(/(?:Tasks per month|Monthly cost):/i);
    await resetScorecardText(page);
    await downloadScorecard(page, info, 'zero-task-costs-no-volume-month-view.png');
    imageText = await scorecardText(page);
    expect(imageText).not.toContain('MONTHLY COST');
    expect(imageText).not.toContain('Cost breakdown · per month');
    expect(imageText).not.toMatch(/Tasks per month:/);

    await page.getByRole('spinbutton', { name: 'Tasks per month', exact: true }).fill('0');
    await expect(output(page, 'Monthly cost')).toHaveText('$0.00');
    await resetScorecardText(page);
    await downloadScorecard(page, info, 'zero-task-costs-explicit-zero-volume.png');
    imageText = await scorecardText(page);
    expect(imageText).toContain('MONTHLY COST');
    expect(imageText).toContain('Tasks per month: 0');
  });

  test('hypothetical CVO overflow is explained on screen, clipboard and PNG; actual zero acceptance remains distinct', async ({ page, context }, info) => {
    await captureScorecardText(page);
    await page.goto('/taskonomics/');
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
    await page.getByRole('button', { name: 'Start blank', exact: true }).click();
    for (const name of names) await amount(page, name).fill(name === 'AI model usage' ? '1e308' : '0');
    await page.getByRole('spinbutton', { name: 'Acceptance (%)', exact: true }).fill('100');
    await openWhatIf(page);
    await results(page).getByRole('button', { name: 'Custom comparison', exact: true }).click();
    const rate = results(page).getByRole('slider', { name: 'Hypothetical acceptance (%)', exact: true });
    await rate.press('Home');
    await rate.press('ArrowRight');
    await expect(output(page, 'Hypothetical cost per accepted task')).toHaveText('—');
    await expect(results(page).getByText(/too large.*supported range/i)).toBeVisible();
    await expect(results(page)).not.toContainText(/no accepted tasks/i);

    const readClipboard = () => page.evaluate(() => navigator.clipboard.readText());
    await results(page).getByRole('button', { name: 'Copy estimate', exact: true }).click();
    await expect.poll(readClipboard).toMatch(/Hypothetical cost per accepted task:.*too large.*supported range/i);
    await resetScorecardText(page);
    await downloadScorecard(page, info, 'hypothetical-cvo-outside-range.png');
    expect(await scorecardText(page)).toContain('These values are too large for the supported range.');

    await openWhatIf(page);
    await page.getByRole('spinbutton', { name: 'Acceptance (%)', exact: true }).fill('1');
    await expect(output(page, 'Cost per accepted task')).toHaveText('—');
    await expect(results(page).getByRole('alert')).toContainText(/too large.*supported range/i);
    await expect(results(page).getByRole('button', { name: 'Copy estimate', exact: true })).toHaveCount(0);
    await expect(results(page).getByRole('button', { name: 'Download scorecard', exact: true })).toHaveCount(0);

    await page.getByRole('spinbutton', { name: 'Acceptance (%)', exact: true }).fill('0');
    await expect(output(page, 'Cost per accepted task')).toHaveText('—');
    await expect(results(page).getByText(/No accepted tasks; cost per accepted task is undefined\./i)).toBeVisible();
    await expect(results(page).getByRole('alert')).toHaveCount(0);
    await results(page).getByRole('button', { name: 'Copy estimate', exact: true }).click();
    await expect.poll(readClipboard).toContain('Not defined (zero acceptance)');
    await resetScorecardText(page);
    await downloadScorecard(page, info, 'actual-zero-acceptance-after-range.png');
    expect(await scorecardText(page)).toContain('No accepted tasks; cost per accepted task is undefined.');

    await page.getByRole('spinbutton', { name: 'Acceptance (%)', exact: true }).fill('1');
    await manualTotal(page, 'AI model usage').fill('1');
    await expect(output(page, 'Cost per accepted task')).toHaveText('$100.00');
    await expect(results(page).getByRole('alert')).toHaveCount(0);
  });

  test('fractional hypothetical acceptance stays the same in the native slider and results', async ({ page }) => {
    await openMonthly(page);
    await page.getByRole('spinbutton', { name: 'Tasks per month', exact: true }).fill('10000');
    await accepted(page).fill('1');
    await openWhatIf(page);
    await results(page).getByRole('button', { name: 'Custom comparison', exact: true }).click();
    await expect(results(page).getByRole('slider', { name: 'Hypothetical accepted tasks' })).toHaveValue('1');
    await page.getByRole('radio', { name: 'Per task', exact: true }).check();
    const rate = results(page).getByRole('slider', { name: 'Hypothetical acceptance (%)', exact: true });
    await expect(output(page, 'Acceptance')).toHaveText('0.01%');
    await expect(rate).toHaveValue('0.01');
    await expect(output(page, 'Hypothetical cost per accepted task')).toHaveText('$52,550.00');
    await selectMonthly(page);
    await expect(results(page).getByRole('slider', { name: 'Hypothetical accepted tasks' })).toHaveValue('1');
    await page.getByRole('radio', { name: 'Per task', exact: true }).check();
    await rate.press('ArrowRight');
    await expect(rate).toHaveValue('1.01');
    await expect(output(page, 'Hypothetical cost per accepted task')).toHaveText('$520.30');
    await expect(output(page, 'Cost per accepted task')).toHaveText('$52,550.00');
  });

  for (const width of [320, 680]) {
    test(`rate-authored monthly hypothetical count stays visible at ${width}px`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 844 });
      await openMonthly(page);
      await page.getByRole('radio', { name: 'Per task', exact: true }).check();
      await page.getByRole('spinbutton', { name: 'Acceptance (%)', exact: true }).fill('76');
      await selectMonthly(page);
      await page.getByRole('spinbutton', { name: 'Tasks per month', exact: true }).fill('3');
      await openWhatIf(page);
      const panel = results(page).locator('details.what-if');
      await panel.getByRole('button', { name: 'Custom comparison', exact: true }).click();

      const rate = panel.getByRole('slider', { name: 'Hypothetical acceptance (%)', exact: true });
      const projection = panel.getByText('Expected accepted tasks/month: 2.28 (calculated from the rate).', { exact: true });
      await expect(rate).toHaveValue('76');
      await expect(projection).toBeVisible();
      expect(await page.locator('html').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);

      await page.getByRole('radio', { name: 'Per task', exact: true }).check();
      await expect(rate).toHaveValue('76');
      await expect(projection).toHaveCount(0);
      await selectMonthly(page);
      await expect(rate).toHaveValue('76');
      await expect(projection).toBeVisible();

      await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
      await results(page).getByRole('button', { name: 'Copy estimate', exact: true }).click();
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toMatch(/Hypothetical expected accepted tasks\/month:\s*2\.28/);
    });
  }

  test('count-authored monthly hypothetical formats its derived percentage without changing authority', async ({ page, context }) => {
    await page.setViewportSize({ width: 1200, height: 844 });
    await openMonthly(page);
    await page.getByRole('spinbutton', { name: 'Tasks per month', exact: true }).fill('3');
    await accepted(page).fill('1');
    await openWhatIf(page);
    const panel = results(page).locator('details.what-if');
    await panel.getByRole('button', { name: 'Custom comparison', exact: true }).click();
    const count = panel.getByRole('slider', { name: 'Hypothetical accepted tasks', exact: true });
    await expect(count).toHaveValue('1');

    await page.getByRole('radio', { name: 'Per task', exact: true }).check();
    const rate = panel.getByRole('slider', { name: 'Hypothetical acceptance (%)', exact: true });
    await expect(rate).toHaveAttribute('step', 'any');
    expect(Number(await rate.inputValue())).toBeCloseTo(100 / 3, 12);
    await expect(panel).toContainText('Acceptance: 33.3% → 33.3%');
    await expect(panel).not.toContainText('33.333333333333336');

    await selectMonthly(page);
    await expect(panel.getByRole('slider', { name: 'Hypothetical accepted tasks', exact: true })).toHaveValue('1');
    await expect(panel.getByText(/Expected accepted tasks\/month:.*calculated from the rate\./, { exact: false })).toHaveCount(0);
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
    await results(page).getByRole('button', { name: 'Copy estimate', exact: true }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('Hypothetical accepted tasks/month: 1');
  });

  test('What if stays open when actual acceptance is cleared and retyped', async ({ page, context }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await openMonthly(page);
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
    await accepted(page).fill('29');
    await openWhatIf(page);
    await customFromHalf(page);
    await page.getByRole('radio', { name: 'Per task', exact: true }).check();

    const panel = results(page).locator('details.what-if');
    const reduction = panel.getByRole('slider', { name: 'Model cost change', exact: true });
    const hypotheticalRate = panel.getByRole('slider', { name: 'Hypothetical acceptance (%)', exact: true });
    const actualRate = page.getByRole('spinbutton', { name: 'Acceptance (%)', exact: true });
    await expect(hypotheticalRate).toHaveValue('27');
    await expect(output(page, 'Hypothetical cost per accepted task')).toHaveText('$292.59');
    await actualRate.press('ControlOrMeta+a');
    await actualRate.press('Backspace');
    await expect(actualRate).toHaveValue('');
    await expect(panel).toHaveJSProperty('open', true);
    await expect(panel.getByText('Comparison paused until cost per accepted task is available.')).toBeVisible();
    await expect(reduction).toHaveValue('-50');
    await expect(reduction).toBeDisabled();
    await expect(hypotheticalRate).toHaveValue('27');
    await expect(output(page, 'Cost per accepted task')).toHaveText('—');
    await expect(output(page, 'Hypothetical cost per accepted task')).toHaveCount(0);
    await expect(results(page).getByRole('button', { name: 'Download scorecard' })).toHaveCount(0);

    await actualRate.pressSequentially('29');
    await actualRate.blur();
    await expect(panel).toHaveJSProperty('open', true);
    await expect(reduction).toBeEnabled();
    await expect(reduction).toHaveValue('-50');
    await expect(hypotheticalRate).toHaveValue('27');
    await expect(output(page, 'Cost per accepted task')).toHaveText('$275.86');
    await expect(output(page, 'Hypothetical cost per accepted task')).toHaveText('$292.59');
    await results(page).getByRole('button', { name: 'Copy estimate', exact: true }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain(
      'Hypothetical comparison: Model cost change -50%; accepted tasks: 27.',
    );
    await selectMonthly(page);
    const actualCount = page.getByRole('spinbutton', { name: 'Accepted tasks per month', exact: true });
    await expect(actualCount).toHaveValue('29');
    await actualCount.press('ControlOrMeta+a');
    await actualCount.press('Backspace');
    await actualCount.pressSequentially('290');
    await expect(actualCount).toHaveValue('290');
    await expect(panel).toHaveJSProperty('open', true);
    await expect(reduction).toBeDisabled();
    await expect(panel.getByRole('slider', { name: 'Hypothetical accepted tasks' })).toHaveValue('27');
    await actualCount.press('Backspace');
    await expect(actualCount).toHaveValue('29');
    await expect(output(page, 'Hypothetical cost per accepted task')).toHaveText('$292.59');
    expect(errors).toEqual([]);
  });

  test('a real pending PNG cannot report success on an edit with an identical clipboard summary', async ({ page, context }, info) => {
    await page.addInitScript(() => {
      const encode = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (callback, ...options) {
        encode.call(this, blob => {
          window.addEventListener('test-finish-scorecard', () => callback(blob), { once: true });
          document.documentElement.dataset.scorecardPending = 'yes';
        }, ...options);
      };
    });
    await page.goto('/taskonomics/');
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
    await page.getByRole('button', { name: 'Start blank', exact: true }).click();
    for (const name of names) await amount(page, name).fill('0');
    await page.getByRole('spinbutton', { name: 'Acceptance (%)', exact: true }).fill('100');
    await selectMonthly(page);
    await page.getByRole('spinbutton', { name: 'Tasks per month', exact: true }).fill('1');

    const model = page.getByRole('group', { name: 'AI model usage', exact: true });
    const finding = page.getByRole('group', { name: 'Finding information', exact: true });
    await model.getByRole('button', { name: 'Add items', exact: true }).click();
    await finding.getByRole('button', { name: 'Add items', exact: true }).click();
    const inputTokens = model.getByRole('spinbutton', { name: 'Uncached input tokens per call', exact: true });
    const requests = finding.getByRole('spinbutton', { name: 'Requests per task', exact: true });
    await model.getByRole('spinbutton', { name: 'Calls per task', exact: true }).fill('1');
    await model.getByRole('spinbutton', { name: 'Output tokens per call', exact: true }).fill('0');
    await model.getByRole('spinbutton', { name: 'Uncached input price', exact: true }).fill('0.1');
    await model.getByRole('spinbutton', { name: 'Output price', exact: true }).fill('0');
    await inputTokens.fill('1');
    await finding.getByRole('spinbutton', { name: 'Unit price', exact: true }).fill('0.0000001');
    await requests.fill('3');

    const copyButton = results(page).getByRole('button', { name: 'Copy estimate', exact: true });
    const readClipboard = () => page.evaluate(() => navigator.clipboard.readText());
    await copyButton.click();
    await expect.poll(readClipboard).toContain('Taskonomics estimate');
    const originalText = await readClipboard();
    const downloadButton = results(page).getByRole('button', { name: 'Download scorecard', exact: true });
    const currentShare = output(page, 'AI model usage share');
    await expect(currentShare).toHaveText('25%');
    await expect(output(page, 'Cost per accepted task')).toHaveText('< $0.000001');
    const downloading = page.waitForEvent('download');
    await downloadButton.click();
    await expect(page.locator('html')).toHaveAttribute('data-scorecard-pending', 'yes');
    await expect(downloadButton).toBeDisabled();
    await inputTokens.fill('3');
    await requests.fill('1');
    await expect(currentShare).toHaveText('75%');
    await expect(output(page, 'Cost per accepted task')).toHaveText('< $0.000001');
    await page.evaluate(() => navigator.clipboard.writeText(''));
    await copyButton.click();
    await expect.poll(readClipboard).toBe(originalText);
    await page.evaluate(() => window.dispatchEvent(new Event('test-finish-scorecard')));
    const download = await downloading;
    const path = info.outputPath('scorecard-from-before-the-edit.png');
    await download.saveAs(path);
    expect((await readFile(path)).readUInt32BE(16)).toBe(1200);
    await expect(downloadButton).toBeEnabled();
    await expect(results(page).getByText('Download started.', { exact: true })).toHaveCount(0);
  });
});

const categories = [
  'AI model usage', 'Finding information', 'Infrastructure',
  'Automated checks', 'Human work', 'Corrections & fallback', 'Downstream consequences', 'Additional costs',
] as const;

function results(page: Page) {
  return page.getByRole('region', { name: 'Results', exact: true });
}
function output(page: Page, name: string) {
  return results(page).getByLabel(name, { exact: true });
}
function manualTotal(page: Page, name: string) {
  return page.getByRole('group', { name, exact: true }).getByRole('spinbutton', { name: /^(?:Cost per task|Cost per month)$/i });
}
async function selectMonthly(page: Page) {
  await page.getByRole('radio', { name: 'Monthly', exact: true }).check();
}
async function openMonthly(page: Page) {
  await page.goto('/taskonomics/');
  await selectMonthly(page);
}
async function startBlankMonthly(page: Page) {
  await page.getByRole('button', { name: 'Start blank', exact: true }).click();
  await selectMonthly(page);
  for (const name of categories) await page.getByRole('group', { name, exact: true }).getByRole('combobox', { name: 'Cost basis', exact: true }).selectOption({ label: 'Per month' });
}
function accepted(page: Page) {
  return page.getByRole('spinbutton', { name: /^(?:Accepted tasks per month|Accepted tasks|Expected accepted tasks\/month)$/i });
}
async function openWhatIf(page: Page) {
  await results(page).locator('summary').filter({ hasText: /^What if\?$/ }).press('Enter');
}
async function customFromHalf(page: Page) {
  await results(page).getByRole('button', { name: 'Model cost −50%', exact: true }).click();
  await results(page).getByRole('button', { name: 'Custom comparison', exact: true }).click();
  const count = results(page).getByRole('slider', { name: 'Hypothetical accepted tasks', exact: true });
  await count.press('ArrowLeft');
  await count.press('ArrowLeft');
}
async function downloadScorecard(page: Page, info: TestInfo, filename: string) {
  const before = await page.locator('input:visible').evaluateAll(elements => elements.map(element => (element as HTMLInputElement).value));
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download scorecard', exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('taskonomics-scorecard.png');
  const path = info.outputPath(filename);
  await download.saveAs(path);
  expect(await download.failure()).toBeNull();
  const bytes = await readFile(path);
  expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  expect(bytes.readUInt32BE(16)).toBe(1200);
  expect(bytes.readUInt32BE(20)).toBeGreaterThan(500);
  // Decode the actual downloaded PNG with the browser, rather than substituting an export result.
  const painted = await page.evaluate(async png => {
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(png)], { type: 'image/png' }));
    const canvas = document.createElement('canvas');
    canvas.width = 200;
    canvas.height = Math.ceil(bitmap.height * 200 / bitmap.width);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('PNG verification requires the native 2D context.');
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let dark = 0;
    let light = 0;
    let lime = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      const red = pixels[i]!;
      const green = pixels[i + 1]!;
      const blue = pixels[i + 2]!;
      if (pixels[i + 3] === 0) continue;
      if (red < 80 && green < 90 && blue < 80) dark++;
      if (red > 180 && green > 180 && blue > 180) light++;
      if (green > 120 && green > red + 10 && green > blue + 20) lime++;
    }
    bitmap.close();
    return { dark, light, lime };
  }, [...bytes]);
  expect(painted.dark).toBeGreaterThan(0);
  expect(painted.light).toBeGreaterThan(0);
  expect(painted.lime).toBeGreaterThan(0);
  expect(await page.locator('input:visible').evaluateAll(elements => elements.map(element => (element as HTMLInputElement).value))).toEqual(before);
  await expect(page.getByRole('button', { name: 'Download scorecard', exact: true })).toBeEnabled();
  return path;
}

async function captureScorecardText(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const original = CanvasRenderingContext2D.prototype.fillText;
    const state = window as Window & { __taskonomicsScorecardText?: string[] };
    state.__taskonomicsScorecardText = [];
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      state.__taskonomicsScorecardText?.push(text);
      if (maxWidth === undefined) return original.call(this, text, x, y);
      return original.call(this, text, x, y, maxWidth);
    };
  });
}

async function scorecardText(page: Page): Promise<string> {
  return page.evaluate(() => {
    const lines = (window as Window & { __taskonomicsScorecardText?: string[] }).__taskonomicsScorecardText ?? [];
    return lines.join(' ').replace(/\s+/g, ' ');
  });
}

async function resetScorecardText(page: Page): Promise<void> {
  await page.evaluate(() => { (window as Window & { __taskonomicsScorecardText?: string[] }).__taskonomicsScorecardText = []; });
}

test('price and acceptance compare against the entered estimate and free model preserves other costs', async ({ page, context }) => {
  await openMonthly(page);
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
  await openWhatIf(page);
  await results(page).getByRole('button', { name: 'Make the model free', exact: true }).click();
  await expect(output(page, 'Hypothetical monthly cost')).toHaveText('$7,800.00');
  await expect(output(page, 'Hypothetical cost per accepted task')).toHaveText('$82.11');
  await customFromHalf(page);
  await expect(results(page).getByRole('slider', { name: 'Model cost change', exact: true })).toHaveValue('-50');
  await expect(results(page).getByRole('slider', { name: 'Hypothetical accepted tasks', exact: true })).toHaveValue('93');
  await expect(output(page, 'Hypothetical monthly cost')).toHaveText('$7,900.00');
  await expect(output(page, 'Hypothetical cost per accepted task')).toHaveText('$84.95');
  await expect(output(page, 'Monthly cost')).toHaveText('$8,000.00');
  await expect(output(page, 'Cost per accepted task')).toHaveText('$84.21');
  await expect(accepted(page)).toHaveValue('95');

  // Seed distinct clipboard text so the share action must actually replace it.
  const work = page.getByRole('spinbutton', { name: 'Tasks per month', exact: true });
  await work.press('ControlOrMeta+A');
  await work.press('ControlOrMeta+C');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('100');
  await results(page).getByRole('button', { name: 'Copy estimate', exact: true }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('$84.95');
  const shared = await page.evaluate(() => navigator.clipboard.readText());
  expect(shared).toContain('$84.21');
  expect(shared).toContain('Hypothetical comparison: Model cost change -50%; accepted tasks: 93.');
  expect(shared).toMatch(/Accepted tasks[^\n]*95/);

  const model = page.getByRole('group', { name: 'AI model usage', exact: true });
  await model.getByRole('button', { name: 'Show details', exact: true }).click();
  await model.getByRole('spinbutton', { name: 'Calls per task', exact: true }).fill('50');
  await model.getByRole('button', { name: 'Hide details', exact: true }).click();
  await expect(output(page, 'Monthly cost')).toHaveText('$8,200.00');
  await expect(output(page, 'Hypothetical monthly cost')).toHaveText('$8,000.00');
  await expect(output(page, 'Hypothetical cost per accepted task')).toHaveText('$86.02');
  await model.getByRole('checkbox', { name: /doesn.t apply/i }).check();
  await expect(output(page, 'Hypothetical monthly cost')).toHaveText('$7,800.00');
  await expect(output(page, 'Hypothetical cost per accepted task')).toHaveText('$83.87');
  await work.fill('120');
  await expect(results(page).getByRole('button', { name: 'Original', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(output(page, 'Hypothetical cost per accepted task')).toHaveCount(0);
  await expect(results(page).getByRole('slider')).toHaveCount(0);
});

for (const width of [1200, 320]) {
  test(`editable custom comparison combines costs and exports exact values at ${width}px`, async ({ page, context }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await captureScorecardText(page);
    await page.goto('/taskonomics/?mode=monthly');
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
    await openWhatIf(page);
    const panel = results(page).locator('details.what-if');
    await panel.getByRole('button', { name: 'Custom comparison', exact: true }).click();
    const model = panel.getByRole('spinbutton', { name: 'Model cost change (%)', exact: true });
    const human = panel.getByRole('spinbutton', { name: 'Human work change (%)', exact: true });
    const correction = panel.getByRole('spinbutton', { name: 'Correction cost change (%)', exact: true });
    await model.fill('100');
    await human.fill('-20');
    await expect(panel.getByRole('slider', { name: 'Model cost change', exact: true })).toHaveValue('100');
    await expect(panel.getByRole('slider', { name: 'Human work change', exact: true })).toHaveValue('-20');
    await expect(output(page, 'Hypothetical monthly cost')).toHaveText('$7,200.00');
    await expect(output(page, 'Hypothetical cost per accepted task')).toHaveText('$75.79');
    await expect(output(page, 'Monthly cost')).toHaveText('$8,000.00');
    await expect(output(page, 'Manual labor baseline per accepted task')).toHaveText('$400.00');
    await expect(panel.getByText(/^Cost per accepted task: \$84.21 → \$75.79/)).toBeVisible();
    await correction.fill('12.5');
    await expect(panel.getByRole('slider', { name: 'Correction cost change', exact: true })).toHaveValue('12.5');
    await expect(output(page, 'Hypothetical monthly cost')).toHaveText('$7,450.00');
    await correction.fill('0');

    // A real unfinished number must pause the scenario, not become zero.
    await human.fill('');
    await human.pressSequentially('-');
    expect(await human.evaluate((el: HTMLInputElement) => el.validity.badInput)).toBe(true);
    await expect(human).toHaveAttribute('aria-invalid', 'true');
    const errorId = await human.getAttribute('aria-describedby');
    await expect(page.locator(`[id="${errorId}"]`)).toHaveText('Enter a change from −100% to +100%.');
    await expect(output(page, 'Hypothetical cost per accepted task')).toHaveCount(0);
    await results(page).getByRole('button', { name: 'Copy estimate', exact: true }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).not.toContain('Hypothetical comparison:');
    await downloadScorecard(page, info, `custom-incomplete-${width}.png`);
    expect(await scorecardText(page)).not.toContain('HYPOTHETICAL');
    await human.fill('-20');
    await expect(output(page, 'Hypothetical cost per accepted task')).toHaveText('$75.79');
    await page.getByRole('radio', { name: 'Per task', exact: true }).check();
    await expect(output(page, 'Hypothetical cost per accepted task')).toHaveText('$75.79');
    await expect(human).toHaveValue('-20');
    await selectMonthly(page);

    await results(page).getByRole('button', { name: 'Copy estimate', exact: true }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('human work change -20%');
    const shared = await page.evaluate(() => navigator.clipboard.readText());
    expect(shared).toContain('Model cost change +100%');
    expect(shared).toContain('Hypothetical AI model usage: $400.00 per month.');
    expect(shared).toContain('Hypothetical Human work: $4,000.00 per month.');
    expect(shared).toContain('Hypothetical monthly cost: $7,200.00');
    expect(shared).toContain('Manual labor baseline: $400.00');
    await resetScorecardText(page);
    await downloadScorecard(page, info, `custom-combined-${width}.png`);
    const image = await scorecardText(page);
    expect(image).toContain('Model cost change +100%');
    expect(image).toContain('human work change -20%');
    expect(image).toContain('$200.00 → $400.00');
    expect(image).toContain('$5,000.00 → $4,000.00');
    expect(image).toContain('$75.79');
    await panel.screenshot({ path: info.outputPath(`custom-controls-${width}.png`) });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    for (const input of [model, human, correction]) {
      const bounds = await input.boundingBox();
      expect(bounds?.height).toBeGreaterThanOrEqual(40);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
    }
  });
}

test('editable hypothetical acceptance preserves actual counts through native retyping and invalid mode changes', async ({ page }) => {
  await page.goto('/taskonomics/?mode=monthly');
  await openWhatIf(page);
  await results(page).getByRole('button', { name: 'Custom comparison', exact: true }).click();
  const panel = results(page).locator('details.what-if');
  const count = panel.getByRole('spinbutton', { name: 'Hypothetical accepted tasks', exact: true });
  await count.fill('29');
  await page.getByRole('radio', { name: 'Per task', exact: true }).check();
  const rate = panel.getByRole('spinbutton', { name: 'Hypothetical acceptance (%)', exact: true });
  await expect(rate).toHaveValue('29');
  await rate.press('ControlOrMeta+a');
  await rate.press('Backspace');
  await expect(output(page, 'Hypothetical cost per accepted task')).toHaveCount(0);
  await rate.pressSequentially('29');
  await selectMonthly(page);
  await expect(count).toHaveValue('29');
  await expect(panel.getByText(/Expected accepted tasks\/month:/)).toHaveCount(0);
  await expect(output(page, 'Hypothetical cost per accepted task')).toHaveText('$275.86');
  await count.fill('');
  await count.pressSequentially('1e');
  await expect(count).toHaveAttribute('aria-invalid', 'true');
  await page.getByRole('radio', { name: 'Per task', exact: true }).check();
  await selectMonthly(page);
  expect(await count.evaluate((el: HTMLInputElement) => el.validity.badInput)).toBe(true);
  await count.fill('95');
  await expect(output(page, 'Hypothetical cost per accepted task')).toHaveText('$84.21');
  await page.getByRole('radio', { name: 'Per task', exact: true }).check();
  await rate.fill('33.3');
  await selectMonthly(page);
  await expect(rate).toHaveValue('33.3');
  await expect(panel.getByText('Expected accepted tasks/month: 33.3 (calculated from the rate).')).toBeVisible();
});

for (const width of [1200, 320]) {
  test(`article link and correction comparison preserve the report and export CVO at ${width}px`, async ({ page, context }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await captureScorecardText(page);
    await page.goto('/taskonomics/?mode=monthly');
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
    await expect(page.getByRole('radio', { name: 'Monthly', exact: true })).toBeChecked();
    await expect(page.getByRole('spinbutton', { name: 'Tasks per month', exact: true })).toHaveValue('100');
    await expect(accepted(page)).toHaveValue('95');
    await expect(output(page, 'Monthly cost')).toHaveText('$8,000.00');
    await expect(output(page, 'Cost per accepted task')).toHaveText('$84.21');
    await page.getByText('How this estimate works', { exact: true }).click();
    await expect(page.getByText(/also called Cost per Verified Outcome \(CVO\)/)).toBeVisible();
    await page.getByText('Manual comparison', { exact: true }).first().click();
    await expect(page.getByText(/Compare assumed manual labor per accepted task/)).toBeVisible();
    await expect(output(page, 'Manual labor baseline per accepted task')).toHaveText('$400.00');

    await openWhatIf(page);
    await results(page).getByRole('button', { name: 'Model cost −50%', exact: true }).click();
    await results(page).getByRole('button', { name: 'Custom comparison', exact: true }).click();
    const correction = results(page).getByRole('slider', { name: 'Correction cost change', exact: true });
    await expect(correction).toHaveValue('0');
    for (let i = 0; i < 5; i++) await correction.press('ArrowRight');
    await expect(correction).toHaveValue('10');
    await expect(output(page, 'Hypothetical monthly cost')).toHaveText('$8,100.00');
    await expect(output(page, 'Hypothetical cost per accepted task')).toHaveText('$85.26');
    await expect(results(page).getByText('Corrections & fallback: $2,000.00 → $2,200.00', { exact: true })).toBeVisible();

    await accepted(page).fill('');
    await expect(correction).toBeDisabled();
    await expect(output(page, 'Hypothetical cost per accepted task')).toHaveCount(0);
    await accepted(page).fill('95');
    await expect(correction).toBeEnabled();
    await expect(correction).toHaveValue('10');
    await page.getByRole('radio', { name: 'Per task', exact: true }).check();
    await expect(output(page, 'Hypothetical cost per accepted task')).toHaveText('$85.26');
    await expect(output(page, 'Cost per accepted task')).toHaveText('$84.21');
    await selectMonthly(page);
    await expect(correction).toHaveValue('10');
    await page.getByRole('group', { name: 'Corrections & fallback', exact: true }).getByRole('button', { name: 'Show details', exact: true }).click();
    await expect(page.getByRole('spinbutton', { name: 'Corrections per month', exact: true })).toHaveValue('20');

    await results(page).getByRole('button', { name: 'Copy estimate', exact: true }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('correction cost change +10%');
    const shared = await page.evaluate(() => navigator.clipboard.readText());
    expect(shared).toContain('Metric: Cost per Verified Outcome (CVO).');
    expect(shared).toContain('Cost per accepted task: $84.21');
    expect(shared).toContain('Hypothetical monthly cost: $8,100.00');
    expect(shared).toContain('Hypothetical cost per accepted task: $85.26');
    expect(shared).toContain('Manual labor baseline: $400.00');
    await downloadScorecard(page, info, `article-comparison-${width}.png`);
    const image = await scorecardText(page);
    expect(image).toContain('Cost per Verified Outcome (CVO)');
    expect(image).toContain('correction cost change +10%');
    expect(image).toContain('$2,000.00 → $2,200.00');
    expect(image).toContain('MANUAL LABOR BASELINE');
    await page.screenshot({ path: info.outputPath(`article-comparison-${width}.png.screen.png`), fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

test('downloads real scorecards for example, custom, undefined, zero and long currency results', async ({ page }, info) => {
  await openMonthly(page);
  await downloadScorecard(page, info, 'scorecard-example.png');
  await openWhatIf(page);
  await customFromHalf(page);
  await downloadScorecard(page, info, 'scorecard-custom.png');
  await results(page).getByRole('slider', { name: 'Hypothetical accepted tasks', exact: true }).press('Home');
  await expect(output(page, 'Hypothetical cost per accepted task')).toHaveText('—');
  await downloadScorecard(page, info, 'scorecard-hypothetical-zero.png');
  await accepted(page).fill('0');
  await expect(output(page, 'Cost per accepted task')).toHaveText('—');
  await downloadScorecard(page, info, 'scorecard-zero-accepted.png');
  await startBlankMonthly(page);
  await expect(page.getByRole('button', { name: 'Download scorecard', exact: true })).toHaveCount(0);
  await page.getByRole('spinbutton', { name: 'Tasks per month', exact: true }).fill('1');
  await accepted(page).fill('1');
  for (const category of categories) await manualTotal(page, category).fill('0');
  await downloadScorecard(page, info, 'scorecard-zero-costs.png');
  await page.getByRole('combobox', { name: 'Currency', exact: true }).selectOption('CAD');
  await manualTotal(page, 'AI model usage').fill('1e120');
  await page.getByRole('group', { name: 'Downstream consequences', exact: true }).getByRole('checkbox', { name: /doesn.t apply/i }).check();
  await downloadScorecard(page, info, 'scorecard-long-cad.png');
});

test('an export failure reports the problem, permits retry and then downloads a native PNG', async ({ page }, info) => {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    let first = true;
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      configurable: true,
      value: function (this: HTMLCanvasElement, ...args: Parameters<HTMLCanvasElement['getContext']>) {
        if (first) { first = false; return null; }
        return original.apply(this, args);
      },
    });
  });
  await openMonthly(page);
  let downloads = 0;
  page.on('download', () => { downloads++; });
  await page.getByRole('button', { name: 'Download scorecard', exact: true }).click();
  await expect(results(page).getByRole('alert')).toBeVisible();
  expect(downloads).toBe(0);
  await expect(page.getByRole('button', { name: 'Download scorecard', exact: true })).toBeEnabled();
  await downloadScorecard(page, info, 'scorecard-after-retry.png');
  expect(downloads).toBe(1);
  await expect(results(page).getByRole('alert')).toHaveCount(0);
});


for (const width of [1200, 390, 320]) {
  test(`tradeoff controls and sharing remain usable at ${width}px with reduced motion`, async ({ page }, info) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setViewportSize({ width, height: width === 1200 ? 620 : 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openMonthly(page);
    if (width === 320) {
      await page.evaluate(() => {
        const sheet = Array.from(document.styleSheets).find(candidate => candidate.href && new URL(candidate.href).origin === location.origin);
        if (!sheet) throw new Error('The production stylesheet is required.');
        sheet.insertRule('html { scrollbar-gutter: stable; }', 0);
      });
      expect(await page.locator('main').evaluate(element => element.getBoundingClientRect().width)).toBe(305);
    }
    const usable = await page.locator('html').evaluate(element => element.clientWidth);
    const download = page.getByRole('button', { name: 'Download scorecard', exact: true });
    const target = await download.boundingBox();
    if (!target) throw new Error('The scorecard action must be visible.');
    expect(target.width).toBeGreaterThanOrEqual(40);
    expect(target.height).toBeGreaterThanOrEqual(40);
    await openWhatIf(page);
    await customFromHalf(page);
    await expect(output(page, 'Hypothetical cost per accepted task')).toHaveText('$84.95');
    for (const control of await results(page).locator('button:visible, input:visible, summary:visible').all()) {
      await control.scrollIntoViewIfNeeded();
      const box = await control.boundingBox();
      if (!box) throw new Error('Each comparison control must be reachable.');
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(usable);
    }
    await results(page).getByRole('slider', { name: 'Hypothetical accepted tasks', exact: true }).press('Home');
    await expect(output(page, 'Hypothetical cost per accepted task')).toHaveText('—');
    await expect(results(page)).toContainText(/no accepted tasks/i);
    await page.getByRole('combobox', { name: 'Currency', exact: true }).selectOption('CAD');
    await expect(output(page, 'Monthly cost')).toHaveText('CA$8,000.00');
    expect(await page.locator('html').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await startBlankMonthly(page);
    await expect(download).toHaveCount(0);
    await page.getByRole('button', { name: 'Restore example', exact: true }).click();
    await selectMonthly(page);
    await expect(results(page).getByRole('slider')).toHaveCount(0);
    await expect(output(page, 'Cost per accepted task')).toHaveText('CA$84.21');
    await downloadScorecard(page, info, `scorecard-${width}px.png`);
    const feedback = results(page).locator('.scorecard-export').getByRole('status');
    await expect(feedback).toHaveText('Download started.');
    const feedbackBox = await feedback.boundingBox();
    if (!feedbackBox) throw new Error('Download feedback must be visible.');
    expect(feedbackBox.x).toBeGreaterThanOrEqual(0);
    expect(feedbackBox.x + feedbackBox.width).toBeLessThanOrEqual(usable);
    const feedbackPanel = await results(page).boundingBox();
    if (!feedbackPanel) throw new Error('Download feedback belongs inside Results.');
    expect(feedbackBox.y + feedbackBox.height).toBeLessThanOrEqual(feedbackPanel.y + feedbackPanel.height);
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
    await results(page).getByRole('button', { name: 'Copy estimate', exact: true }).click();
    const copied = results(page).locator('.copy-status');
    await expect(copied).toHaveText('Estimate copied.');
    const copiedBox = await copied.boundingBox();
    const downloadedBox = await feedback.boundingBox();
    if (!copiedBox || !downloadedBox) throw new Error('Both sharing confirmations must remain readable.');
    expect(copiedBox.y + copiedBox.height).toBeLessThanOrEqual(downloadedBox.y);
    expect(await page.locator('html').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    if (width === 1200) {
      await page.getByRole('group', { name: 'Downstream consequences', exact: true }).scrollIntoViewIfNeeded();
      const panel = await results(page).boundingBox();
      if (!panel) throw new Error('The summary must remain visible after exporting.');
      expect(panel.y).toBeGreaterThanOrEqual(0);
      expect(panel.y + panel.height).toBeLessThanOrEqual(620);
    }
    expect(errors).toEqual([]);
  });
}
