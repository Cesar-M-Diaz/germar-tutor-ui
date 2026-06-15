import { test, expect } from '@playwright/test';

const mockProvider = { id: 'test-provider', name: 'Test Provider' };
const mockModel = { id: 'test-model', name: 'Test Model' };

function uiMessageStream(text: string) {
  const id = 'msg-test';
  const chunks = [
    { type: 'text-start', id },
    { type: 'text-delta', id, delta: text },
    { type: 'text-end', id },
  ];
  const body = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
  return {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'x-vercel-ai-ui-message-stream': 'v1',
      'Cache-Control': 'no-cache',
    },
    body,
  };
}

test.beforeEach(async ({ page }) => {
  await page.route('/api/providers', async (route) => {
    await route.fulfill({ json: { providers: [mockProvider] } });
  });
  await page.route(`/api/providers/${mockProvider.id}/models`, async (route) => {
    await route.fulfill({ json: { models: [mockModel] } });
  });
  await page.goto('/session/2026-06-09/politik');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  // Wait for React hydration + provider data load before interacting.
  await page.getByRole('button', { name: mockModel.id }).waitFor();
});

test('markdown content shifts left when the assistant drawer opens', async ({ page }) => {
  const article = page.locator('article').first();
  await article.waitFor();
  const before = await article.boundingBox();
  expect(before).not.toBeNull();

  await page.getByTestId('assistant-toggle').click();
  await page.getByTestId('chat-drawer').waitFor();
  await page.waitForTimeout(400);

  const after = await article.boundingBox();
  expect(after).not.toBeNull();
  expect(after!.width).toBeLessThan(before!.width);
  expect(after!.x + after!.width).toBeLessThan(before!.x + before!.width);
});

test('chat drawer fills the visible height and does not grow with messages', async ({ page }) => {
  await page.route('/api/chat', async (route) => {
    await route.fulfill(uiMessageStream('Respuesta de prueba'));
  });

  await page.getByTestId('assistant-toggle').click();
  const drawer = page.getByTestId('chat-drawer');
  await drawer.waitFor();

  const initial = await drawer.boundingBox();
  expect(initial).not.toBeNull();

  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();
  expect(initial!.height).toBeLessThanOrEqual(viewport!.height);

  const input = page.getByTestId('chat-input');
  const send = page.getByTestId('chat-send');
  for (let i = 0; i < 5; i++) {
    await input.fill(`mensaje ${i}`);
    await send.click();
    await page.getByText('Respuesta de prueba').last().waitFor();
  }

  const after = await drawer.boundingBox();
  expect(after).not.toBeNull();
  expect(after!.height).toBe(initial!.height);
  expect(after!.y).toBe(initial!.y);
  expect(after!.y + after!.height).toBeLessThanOrEqual(viewport!.height);
});

test('chat sends a message and displays the assistant response', async ({ page }) => {
  await page.route('/api/chat', async (route) => {
    await route.fulfill(uiMessageStream('Hola, ¿en qué puedo ayudarte?'));
  });

  await page.getByTestId('assistant-toggle').click();
  await page.getByTestId('chat-drawer').waitFor();

  await page.getByTestId('chat-input').fill('hola');
  await page.getByTestId('chat-send').click();

  await expect(page.getByText('Hola, ¿en qué puedo ayudarte?')).toBeVisible();
});

test('chat displays an error when the API fails', async ({ page }) => {
  await page.route('/api/chat', async (route) => {
    await route.fulfill({
      status: 400,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'Modelo no disponible' }),
    });
  });

  await page.getByTestId('assistant-toggle').click();
  await page.getByTestId('chat-drawer').waitFor();

  await page.getByTestId('chat-input').fill('hola');
  await page.getByTestId('chat-send').click();

  await expect(page.getByTestId('chat-error')).toBeVisible();
  await expect(page.getByText('Modelo no disponible')).toBeVisible();
});

test('thinking tags from reasoning models are hidden and markdown is rendered', async ({ page }) => {
  await page.route('/api/chat', async (route) => {
    await route.fulfill(
      uiMessageStream(
        '<think>rascándose la cabeza</think>**Respuesta visible**',
      ),
    );
  });

  await page.getByTestId('assistant-toggle').click();
  await page.getByTestId('chat-drawer').waitFor();

  await page.getByTestId('chat-input').fill('algo');
  await page.getByTestId('chat-send').click();

  await expect(page.getByText('Respuesta visible')).toBeVisible();
  await expect(page.getByText('rascándose la cabeza')).toHaveCount(0);
});
