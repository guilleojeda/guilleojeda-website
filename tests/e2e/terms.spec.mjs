import { expect, test } from '@playwright/test';

for (const path of ['/terms/', '/es/terms/']) {
  const es = path.startsWith('/es/');
  test(path + ' presents the approved terms and equivalent footer links', async ({ page }) => {
    await page.goto(es ? '/es/' : '/');
    const footer = page.locator('footer.site-footer');
    const termsLink = footer.locator(`a[href="${path}"]`);
    await expect(termsLink).toHaveText(es ? 'Términos de uso' : 'Terms of use');
    await expect(page.locator('header a[href$="/terms/"]')).toHaveCount(0);
    await termsLink.click();
    await expect(page).toHaveURL(path);

    const terms = page.locator('#terms');
    await expect(terms).toBeVisible();
    await expect(terms.locator('h1')).toHaveText(es ? 'Términos de uso' : 'Terms of Use');
    await expect(terms.locator('h2')).toHaveText(es
      ? ['Compartir y reutilizar contenido', 'Ejemplos técnicos', 'Videos y estadísticas', 'Privacidad y contacto']
      : ['Sharing and reusing content', 'Technical examples', 'Videos and statistics', 'Privacy and contact']);
    await expect(terms).toContainText(es
      ? 'Al usar guilleojeda.com, aceptás estos términos.'
      : 'By using guilleojeda.com, you agree to these terms.');
    await expect(page.locator('body')).not.toContainText(/borrador|draft/i);

    await expect(terms.locator('a[href="https://www.youtube.com/t/terms"]')).toHaveCount(1);
    await expect(terms.locator('a[href="https://www.linkedin.com/in/guilleojeda"]')).toHaveCount(1);
    await expect(terms.locator('a[href="' + (es ? '/es/content-statistics/privacy/' : '/content-statistics/privacy/') + '"]')).toHaveCount(1);

    await expect(termsLink).toHaveCount(1);
    await expect(footer.locator('a[href="' + (es ? '/es/content-statistics/privacy/' : '/content-statistics/privacy/') + '"]')).toHaveCount(1);
    await expect(page.locator('.lang-toggle')).toHaveAttribute('href', es ? '/terms/' : '/es/terms/');
    await expect(page.locator('nav a[href$="/terms/"]')).toHaveCount(0);
    await expect(page.locator('html')).toHaveAttribute('lang', es ? 'es' : 'en');
  });
}
