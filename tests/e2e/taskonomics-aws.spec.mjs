import { expect, test } from '@playwright/test';

// This suite intentionally covers only AWS integration behavior. Navigation, language
// switching, privacy, Gateway scenarios and exports have separate acceptance coverage.
const routes = [
  { language: 'English', path: '/taskonomics/?mode=monthly', spanish: false },
  { language: 'Spanish', path: '/es/taskonomics/?mode=monthly', spanish: true },
];

const categoryNames = {
  model: /^(?:AI model usage|Uso de modelos?(?: de)? IA|Uso del modelo(?: de IA)?)$/i,
  finding: /^(?:Finding information|Búsqueda de información|Buscar información|Información)$/i,
  infrastructure: /^(?:Infrastructure|Infraestructura)$/i,
  checks: /^(?:Automated checks|Controles automatizados|Comprobaciones automatizadas|Verificaciones automáticas)$/i,
};

const labels = {
  details: /^(?:Show|Hide|Monthly|Mostrar|Ocultar|Ver) (?:details|detalles|mensuales)/i,
  awsChooser: /^(?:Use AWS services|Usar servicios AWS|Usar servicios de AWS|Servicios AWS)$/i,
  awsService: /^(?:AWS service|Servicio(?: de)? AWS)$/i,
  addAwsService: /^(?:Add AWS service|Agregar servicio(?: de)? AWS)$/i,
  model: /^(?:Model|Modelo)$/i,
  pricingOption: /^(?:Pricing option|Opción de precio)$/i,
  cacheReads: /^(?:Include cache reads|Incluir lecturas de caché|Incluir lecturas de cache)$/i,
  cacheReadTokens: /^(?:Cache-read tokens per call|Tokens de lectura de caché por llamada|Tokens de lectura de cache por llamada)$/i,
  currency: /^(?:Currency|Moneda)$/i,
  knownSubtotal: /^(?:Known subtotal|Subtotal conocido)$/i,
  cvo: /^(?:Cost per accepted task|Costo por tarea aceptada)$/i,
  monthlyCost: /^(?:Cost per month|Costo por mes|Costo mensual)$/i,
  rawIndexedData: /^(?:Raw indexed data \(GB-month\)|Datos indexados sin procesar \(GB-mes\))$/i,
  retrieveCalls: /^(?:Retrieve calls per task|Llamadas Retrieve por tarea)$/i,
  retrievalOption: /^(?:Retrieval option|Opción de recuperación)$/i,
  separateCharges: /^(?:Separate charges|Cargos separados)$/i,
  addCustomModel: /^(?:Add custom agentic model usage|Agregar.*modelo.*(?:agéntico|agentic).*personalizado)$/i,
  callsPerTask: /^(?:Calls per task|Llamadas por tarea)$/i,
  inputTokens: /^(?:Uncached input tokens per call|Tokens de entrada sin caché por llamada|Tokens de entrada sin cache por llamada)$/i,
  outputTokens: /^(?:Output tokens per call|Tokens de salida por llamada)$/i,
  inputPrice: /^(?:Uncached input price|Precio de entrada sin caché|Precio de entrada sin cache)$/i,
  outputPrice: /^(?:Output price|Precio de salida)$/i,
  allocateShare: /^(?:Allocate a shared cost|Asignar un costo compartido|Distribuir un costo compartido)$/i,
  share: /^(?:Share attributable to this workload \(%\)|Participación atribuible a esta carga \(%\)|Porcentaje atribuible a esta carga \(%\))$/i,
  removeItem: /^(?:Remove item|Eliminar elemento|Eliminar ítem|Eliminar fila)$/i,
};

const serviceFamilies = [
  {
    category: categoryNames.infrastructure,
    services: [
      /AgentCore Gateway/i,
      /AgentCore Runtime/i,
      /AgentCore Browser/i,
      /AgentCore Code Interpreter/i,
      /AgentCore Identity/i,
    ],
  },
  {
    category: categoryNames.finding,
    services: [
      /AgentCore Web Search/i,
      /AgentCore Web Answer/i,
      /AgentCore Memory/i,
      /Bedrock Knowledge Base|Base de conocimiento de Bedrock/i,
      /OpenSearch Serverless/i,
    ],
  },
  {
    category: categoryNames.checks,
    services: [
      /Bedrock Guardrails/i,
      /AgentCore Policy/i,
    ],
  },
];

const modelCatalog = [
  /Nova Micro/i,
  /Nova Lite/i,
  /Nova Pro/i,
  /Nova 2 Lite/i,
  /Claude Haiku 5\.5/i,
  /Claude Sonnet 5\.5/i,
  /Claude Opus 5\.5/i,
  /Mistral Large 3/i,
  /Titan Text Embeddings V2/i,
  /Cohere Embed English v3/i,
  /Cohere Embed Multilingual v3/i,
  /Cohere Rerank 3\.5/i,
];

const undefinedAmount = new RegExp(`${String.fromCharCode(0x2014)}|indefinido|undefined`, 'i');

function category(page, name) {
  return page.getByRole('group', { name }).first();
}

function usageEntry(container, number) {
  return container.getByRole('group', { name: new RegExp(`^(?:Usage|Uso)(?: entry| entrada)? ${number}$`, 'i') }).first();
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function numberPattern(value) {
  const [integer, fraction] = value.toFixed(2).split('.');
  const grouped = integer.length > 3
    ? `${escapeRegExp(integer.slice(0, -3))}[.,]${escapeRegExp(integer.slice(-3))}`
    : escapeRegExp(integer);
  return new RegExp(`(?<![0-9])${grouped}[.,]${escapeRegExp(fraction)}(?![0-9])`);
}

async function openTaskonomics(page, route) {
  const response = await page.goto(route.path, { waitUntil: 'domcontentloaded' });
  expect(response, `${route.path} must return a response`).not.toBeNull();
  expect(response.status(), `${route.path} must return HTTP 200`).toBe(200);
  expect(new URL(page.url()).pathname).toBe(route.path.split('?')[0]);
  await expect(page.locator('h1')).toHaveText('Taskonomics');
  await expect(page.locator('main iframe')).toHaveCount(0);
  await expect(page.getByRole('radio', { name: route.spanish ? 'Mensual' : 'Monthly', exact: true })).toBeChecked();
}

async function openDetails(container) {
  const button = container.getByRole('button', { name: labels.details }).first();
  await expect(button).toBeVisible();
  if (await button.getAttribute('aria-expanded') !== 'true') await button.click();
}

async function selectOptionMatching(select, patterns, description) {
  const options = await select.locator('option').allTextContents();
  const label = options.find(option => patterns.some(pattern => pattern.test(option)));
  expect(label, `${description} must be available; got ${JSON.stringify(options)}`).toBeDefined();
  await select.selectOption({ label });
}

async function addAwsService(page, targetCategory, servicePattern) {
  await openDetails(targetCategory);
  const chooser = targetCategory.locator('summary').filter({ hasText: labels.awsChooser }).first();
  await expect(chooser).toBeVisible();
  if (await chooser.locator('xpath=..').getAttribute('open') === null) await chooser.click();
  const picker = targetCategory.getByRole('combobox', { name: labels.awsService }).first();
  await selectOptionMatching(picker, [servicePattern], `AWS service ${servicePattern}`);
  await targetCategory.getByRole('button', { name: labels.addAwsService }).click();
  return page.getByRole('group', { name: servicePattern }).last();
}

async function openPricingDetails(container) {
  const summary = container.locator('summary').filter({ hasText: /^(?:Pricing details|Detalles de precios)$/i }).first();
  await expect(summary).toBeVisible();
  if (await summary.locator('xpath=..').getAttribute('open') === null) await summary.click();
  return summary.locator('xpath=..');
}

for (const route of routes) {
  test.describe(`${route.language} AWS integration`, () => {
    test('Bedrock catalog exposes generation, embedding and reranking families with dated pricing metadata', async ({ page }) => {
      await openTaskonomics(page, route);
      const models = category(page, categoryNames.model);
      await openDetails(models);
      const usage = usageEntry(models, 1);
      const picker = usage.getByRole('combobox', { name: labels.model });
      const options = await picker.locator('option').allTextContents();

      for (const expected of modelCatalog) {
        expect(options.some(option => expected.test(option)), `Bedrock catalog is missing ${expected}`).toBe(true);
      }

      await selectOptionMatching(picker, [/Nova 2 Lite/i], 'Nova 2 Lite');
      const pricing = usage.getByRole('combobox', { name: labels.pricingOption });
      await selectOptionMatching(pricing, [/Global|Global geográfico|Global geográfica/i], 'Nova 2 Lite global pricing');
      await usage.getByRole('checkbox', { name: labels.cacheReads }).check();
      const cacheTokens = usage.getByRole('spinbutton', { name: labels.cacheReadTokens });
      await cacheTokens.fill('1000');

      await expect(models.getByLabel(labels.monthlyCost)).toContainText(numberPattern(46.44));
      const details = await openPricingDetails(usage);
      await expect(details).toContainText(/global\.amazon\.nova-2-lite-v1:0/i);
      await expect(details).toContainText(/(?:N\. Virginia|Virginia del Norte|us-east-1)/i);
      await expect(details).toContainText(/November 16, 2026|16 de noviembre de 2026|2026-11-16/i);
      await expect(details).toContainText(/(?:1M|1 M|million|millón|tokens?)/i);
      await expect(details.locator('a[href*="aws.amazon.com/bedrock/pricing"]')).toHaveCount(1);
      await expect(details.locator('a[href*="aws.amazon.com/bedrock/pricing"]')).toHaveAttribute('href', /aws\.amazon\.com\/bedrock\/pricing/);
    });

    test('AWS chooser keeps all assistant service families available by category', async ({ page }) => {
      await openTaskonomics(page, route);

      for (const family of serviceFamilies) {
        const target = category(page, family.category);
        await openDetails(target);
        const chooser = target.locator('summary').filter({ hasText: labels.awsChooser }).first();
        await expect(chooser).toBeVisible();
        if (await chooser.locator('xpath=..').getAttribute('open') === null) await chooser.click();
        const picker = target.getByRole('combobox', { name: labels.awsService }).first();
        const options = await picker.locator('option').allTextContents();
        for (const expected of family.services) {
          expect(options.some(option => expected.test(option)), `AWS chooser is missing ${expected}`).toBe(true);
        }
      }
    });

    test('currency recovery retains Bedrock usage and keeps USD references, sources, units and date', async ({ page }) => {
      await openTaskonomics(page, route);
      const models = category(page, categoryNames.model);
      await openDetails(models);
      const usage = usageEntry(models, 1);
      const picker = usage.getByRole('combobox', { name: labels.model });
      await selectOptionMatching(picker, [/Nova 2 Lite/i], 'Nova 2 Lite');
      await selectOptionMatching(usage.getByRole('combobox', { name: labels.pricingOption }), [/Global/i], 'Global pricing');
      const cached = usage.getByRole('spinbutton', { name: labels.cacheReadTokens });
      await usage.getByRole('checkbox', { name: labels.cacheReads }).check();
      await cached.fill('1000');
      const originalInput = usage.getByRole('spinbutton', { name: labels.inputTokens });
      const originalValue = await originalInput.inputValue();

      const currency = page.getByRole('combobox', { name: labels.currency });
      await currency.selectOption('EUR');
      await expect(usage.getByRole('alert')).toContainText(/USD|dólar|dolar|EUR/i);
      await expect(usage).toContainText(/(?:\$|USD).*0[.,]075|0[.,]075.*(?:\$|USD)/i);
      await expect(page.getByLabel(labels.knownSubtotal)).toContainText(numberPattern(7800));
      await expect(page.getByLabel(labels.cvo)).toContainText(undefinedAmount);

      await currency.selectOption('USD');
      // Nova 2 Lite replaces the illustrative $200 model charge, so the
      // recovered estimate is $82.59 CVO rather than the untouched example's $84.21.
      await expect(page.getByLabel(labels.cvo)).toContainText(numberPattern(82.59));
      await expect(originalInput).toHaveValue(originalValue);
      await expect(models.getByLabel(labels.monthlyCost)).toContainText(numberPattern(46.44));
    });

    test('Knowledge Base separate charges focus the new model and preserve independent drafts after switching and removal', async ({ page }) => {
      await openTaskonomics(page, route);
      const finding = category(page, categoryNames.finding);
      const kb = await addAwsService(page, finding, /Bedrock Knowledge Base|Base de conocimiento de Bedrock/i);
      await kb.getByRole('spinbutton', { name: labels.rawIndexedData }).fill('2');
      await kb.getByRole('spinbutton', { name: labels.retrieveCalls }).fill('20');

      const models = category(page, categoryNames.model);
      await openDetails(models);
      const original = usageEntry(models, 1);
      const originalInput = original.getByRole('spinbutton', { name: labels.inputTokens });
      await originalInput.fill('21000');

      await selectOptionMatching(kb.getByRole('combobox', { name: labels.retrievalOption }), [/Custom agentic retrieval|Recuperación agéntica personalizada/i], 'custom agentic retrieval');
      const separate = kb.locator('summary').filter({ hasText: labels.separateCharges }).first();
      await expect(separate).toBeVisible();
      if (await separate.locator('xpath=..').getAttribute('open') === null) await separate.click();
      const addModel = kb.getByRole('button', { name: labels.addCustomModel });
      await expect(addModel).toBeVisible();
      await addModel.click();

      const added = usageEntry(models, 2);
      const addedModel = added.getByRole('combobox', { name: labels.model });
      await expect(addedModel).toBeFocused();
      await selectOptionMatching(addedModel, [/^Other$|^Otro$/i], 'manual model option');
      await added.getByRole('spinbutton', { name: labels.callsPerTask }).fill('1');
      await added.getByRole('spinbutton', { name: labels.inputTokens }).fill('1000');
      await added.getByRole('spinbutton', { name: labels.outputTokens }).fill('0');
      await added.getByRole('spinbutton', { name: labels.inputPrice }).fill('100');
      await added.getByRole('spinbutton', { name: labels.outputPrice }).fill('0');

      const allocation = added.locator('summary').filter({ hasText: labels.allocateShare }).first();
      await allocation.click();
      const share = added.getByRole('spinbutton', { name: labels.share });
      await share.fill('25');
      await expect(share).toHaveValue('25');
      await expect(originalInput).toHaveValue('21000');
      await expect(models.getByRole('group', { name: /^(?:Usage|Uso) 1$/i })).toHaveCount(1);
      await expect(models.getByRole('group', { name: /^(?:Usage|Uso) 2$/i })).toHaveCount(1);

      await selectOptionMatching(kb.getByRole('combobox', { name: labels.retrievalOption }), [/^Standard retrieval$|^Recuperación estándar$/i], 'standard retrieval');
      await expect(originalInput).toHaveValue('21000');
      await expect(share).toHaveValue('25');

      const remove = kb.getByRole('button', { name: labels.removeItem });
      await expect(models.getByLabel(labels.monthlyCost)).toContainText(numberPattern(207.50));
      await remove.click();
      await expect(kb).toHaveCount(0);
      await expect(models.getByLabel(labels.monthlyCost)).toContainText(numberPattern(207.50));
      await expect(page.getByLabel(labels.cvo)).toContainText(numberPattern(84.29));
      await expect(models.getByRole('group', { name: /^(?:Usage|Uso) 2$/i })).toHaveCount(1);
      await expect(share).toHaveValue('25');
      await expect(originalInput).toHaveValue('21000');
    });
  });
}
