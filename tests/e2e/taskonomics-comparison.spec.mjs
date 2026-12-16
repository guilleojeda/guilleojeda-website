import { test, expect } from '@playwright/test';

for (const locale of ['en', 'es']) test.describe(locale, () => {
  const es = locale === 'es';
  const monthly = (es ? '/es' : '') + '/taskonomics/?mode=monthly';
  const panel = page => page.getByRole('region', { name: es ? /^Resultados$/ : /^Results$/ });
  const result = page => panel(page).getByLabel(es ? 'Costo por tarea aceptada' : 'Cost per accepted task', { exact: true });
  const baseline = page => panel(page).getByLabel(es ? /(?:comparación|costo).*manual/i : /Manual labor baseline/i);
  const hypothesis = page => panel(page).getByLabel(es ? /(?:hipotético|simulado).*por tarea aceptada|por tarea aceptada.*(?:hipotético|simulado)/i : /Hypothetical cost per accepted task/i);

  test.beforeEach(async ({ page }) => {
    const response = await page.goto(monthly);
    expect(response?.status(), monthly).toBe(200);
    await expect(result(page)).toHaveText(es ? /84,21/ : /84\.21/);
  });

  test(`changing the shared labor rate updates linked activities, not independent rates`, async ({ page }) => {
    const human = page.getByRole('group', { name: es ? 'Trabajo humano' : 'Human work', exact: true });
    await human.getByRole('button', { name: es ? /mostrar detalles|ver detalles/i : /show details/i }).click();
    await human.getByRole('button', { name: es ? /editar.*(?:tarifa|costo).*compartid/i : /edit shared hourly rate/i }).click();
    const shared = page.getByRole('spinbutton', { name: es ? /costo laboral por hora|tarifa por hora compartida/i : /hourly labor cost/i });
    await expect(shared).toBeFocused();
    await shared.fill('60');
    // 100 h of regular work and 40 h of corrections at 60, plus 1000 in other costs.
    await expect(result(page)).toHaveText(/98[.,]95/);
    await expect(baseline(page)).toHaveText(/480[.,]00/);
    const rate = human.getByRole('combobox', { name: es ? /tarifa (?:por hora|horaria)/i : /^hourly rate$/i });
    await rate.selectOption({ label: es ? 'Tarifa personalizada' : 'Custom rate' });
    await human.getByRole('spinbutton', { name: es ? /tarifa.*personalizada/i : /custom hourly rate/i }).fill('80');
    await shared.fill('70');
    // Only the 40 correction hours now inherit the shared rate.
    await expect(result(page)).toHaveText(/124[.,]21/);
    await expect(baseline(page)).toHaveText(/560[.,]00/);
    await expect(panel(page).getByLabel(es ? 'Costo mensual' : 'Monthly cost', { exact: true })).toHaveText(/11[.,\s]?800[.,]00/);
  });

  test(`actual results, group shares and custom scenarios keep distinct sources`, async ({ page }) => {
    const results = panel(page);
    await expect(results).toContainText(es ? /trabajo humano.*62,5\s*%/i : /human work.*62\.5\s*%/i);
    await expect(results).toContainText(es ? /trabajo humano y correcciones\s*87,5\s*%/i : /human work and corrections\s*87\.5\s*%/i);
    const summary = results.locator('summary').filter({ hasText: es ? /Simular cambios/i : /What if/i });
    await summary.click();
    const simulate = name => results.getByRole('button', { name }).click();
    await simulate(es ? /modelo.*(?:gratis|gratuito|sin costo)/i : /make the model free/i);
    await expect(hypothesis(page)).toHaveText(/82[.,]11/);
    await simulate(es ? /trabajo humano.*20/i : /human work.*20/i);
    await expect(hypothesis(page)).toHaveText(/73[.,]68/);
    await simulate(es ? /modelo.*50/i : /model cost.*50/i);
    await simulate(es ? /personalizad/i : /custom comparison/i);
    const model = es ? /(?:cambio|variación).*modelo/i : /model cost change/i;
    const corrections = es ? /(?:cambio|variación).*correcci/i : /correction cost change/i;
    await expect(results.getByRole('slider', { name: model })).toHaveValue('-50');
    await expect(results.getByRole('spinbutton', { name: model })).toHaveValue('-50');
    const correction = results.getByRole('spinbutton', { name: corrections });
    await correction.fill('10');
    await expect(results.getByRole('slider', { name: corrections })).toHaveValue('10');
    await expect(hypothesis(page)).toHaveText(/85[.,]26/);
    const accepted = results.getByRole('spinbutton', { name: es ? /tareas aceptadas.*(?:hipotéticas|simuladas)/i : /hypothetical accepted tasks/i });
    await expect(accepted).toHaveValue('95');
    await accepted.fill('90');
    await expect(hypothesis(page)).toHaveText(/90[.,]00/);
    await correction.fill('101');
    await expect(hypothesis(page)).toHaveCount(0);
    await expect(result(page)).toHaveText(/84[.,]21/);
    await expect(baseline(page)).toHaveText(/400[.,]00/);
    await correction.fill('10');
    await expect(hypothesis(page)).toHaveText(/90[.,]00/);
    await page.getByRole('spinbutton', { name: es ? /^tareas por mes/i : /^tasks per month/i }).fill('200');
    await expect(result(page)).toHaveText(/88[.,]95/);
    await expect(hypothesis(page)).toHaveCount(0);
    await expect(results.getByRole('slider')).toHaveCount(0);
    await simulate(es ? /modelo.*50/i : /model cost.*50/i);
    await expect(hypothesis(page)).toHaveText(/86[.,]84/);
    await summary.click();
    await summary.click();
    await expect(hypothesis(page)).toHaveCount(0);
  });
});
