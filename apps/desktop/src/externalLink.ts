import { invoke } from '@tauri-apps/api/core';

/**
 * Hands a product-displayed GitHub link to the backend, which validates it again
 * and opens it in the OS default browser.
 *
 * Tauri's default new-window policy is `Deny`: a plain `<a target="_blank">`
 * never reaches the browser on Windows WebView2. Every external link therefore
 * goes through this explicit command instead of relying on the new-window request.
 */
export async function openExternalUrl(url: string): Promise<void> {
  await invoke<void>('open_external_url', { url });
}
