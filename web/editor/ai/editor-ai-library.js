import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweHost } from '../boot/editor-host.js';

export async function aiLibrary(action, payload = {}) {
  const response = await MaweHost.server.fetch('/api/ai/library', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestToken: MaweBoot.SERVER_CONFIG.requestToken, action, payload }),
  });
  const body = await response.json();
  if (!response.ok || (!body.ok && body.code !== 'exists')) throw new Error(MAWE_I18N.feedback(body) || body.detail || '无法读写本机预设或核验词库。');
  return body;
}
