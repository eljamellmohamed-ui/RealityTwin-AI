// Client for the OPTIONAL external-model relay (server/assistant-relay.mjs).
// Guard rails enforced here AND in the UI:
//  1. Disabled unless the project has aiConsent.enabled === true (admin-set,
//     recorded in the audit chain).
//  2. The exact JSON packet is previewed to the user before each send.
//  3. Only buildContextPacket() output is sent — never point clouds or files.
// The relay keeps the model API credential server-side; the browser never holds it.

export async function askRemote({ endpoint, question, packet, lang, consent, signal }) {
  if (!consent || consent.enabled !== true) throw new Error('External AI is not enabled for this project');
  if (!endpoint) throw new Error('No relay endpoint configured');
  const res = await fetch(endpoint.replace(/\/$/, '') + '/v1/assist', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ question, context: packet, lang }),
    signal,
  });
  if (!res.ok) throw new Error(`Relay error ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const body = await res.json();
  return { text: body.text, model: body.model, grounded: false, external: true, stopReason: body.stop_reason };
}
